"use strict";
const byId = id => document.getElementById(id);
const input = byId("inputText");
const storageKey = "hotsuma-recitation-free-v1";
let corpus;
let anchor = null;
let composing = false;

// 一致位置は照合用の通し番号で扱い、画面に出すときだけ原文の位置に戻す。
// Array.fromで数えるので、補助漢字なども一文字として位置を数える。
function foldKana(value) {
    return value.normalize("NFC").replace(/[ァ-ヶヽヾ]/g,
        ch => String.fromCharCode(ch.charCodeAt(0) - 0x60));
}

function sounds(value) {
    return Array.from(foldKana(value).replace(/\s/gu, ""));
}

function buildCorpus(entries) {
    const chars = [];
    const indents = new Map();
    const segments = [];
    const starts = new Map();
    const rows = new Map();
    for (const { aya, data } of entries) {
        const match = /aya(\d+)([^.]*)/i.exec(aya.file);
        const fallback = match ? "第" + Number(match[1]) + "アヤ" + match[2] : aya.file;
        const name = String(aya.title || aya.id || "");
        const title = !name || name === fallback ? fallback : fallback + "（" + name + "）";
        let ayaLine = 0;
        const ayaRows = [];
        rows.set(aya.file, ayaRows);
        const pages = Array.isArray(data) ? data : [data];
        for (const [pageIndex, page] of pages.entries()) {
            const lines = page.行 ?? page.lines;
            if (!Array.isArray(lines) && typeof lines !== "string") throw Error(aya.file + " の行を読み取れません");
            for (const [row, line] of (Array.isArray(lines) ? lines : [lines]).entries()) {
                if (typeof line !== "string") throw Error(aya.file + " に文字列以外の行があります");
                ayaRows.push(chars.length);
                ayaLine++;
                // 原文で上段と下段を分けている最初の空白を境にする。
                // 行頭に空白だけの上段がある場合も下段の位置を保つ。
                const split = /[ \t\u3000]+/.exec(line.trimEnd());
                if (split && split.index === 0) indents.set(chars.length, split[0].length);
                const halves = split
                    ? [line.slice(0, split.index), line.slice(split.index + split[0].length)]
                    : [line];
                halves.forEach((part, half) => {
                    const letters = sounds(part);
                    if (!letters.length) return;
                    segments.push({ offset: chars.length, file: aya.file, title, page: page.ページ || String(pageIndex + 1),
                        row: row + 1, ayaLine, half });
                    for (const letter of letters) {
                        if (!starts.has(letter)) starts.set(letter, []);
                        starts.get(letter).push(chars.length);
                        chars.push(letter);
                    }
                });
            }
        }
    }
    if (!chars.length) throw Error("照合する本文がありません");
    return { chars, segments, starts, rows, indents };
}

function locate(offset) {
    const parts = corpus.segments;
    let left = 0, right = parts.length;
    while (left + 1 < right) {
        const mid = Math.floor((left + right) / 2);
        if (parts[mid].offset <= offset) left = mid;
        else right = mid;
    }
    return parts[left];
}

function positionParts(offset) {
    const s = locate(offset);
    return [s.title + "　" + s.page + "・" + s.row + "行目",
        ["上段", "下段"][s.half] + " " + (offset - s.offset + 1) + "文字目（アヤ通算 " + s.ayaLine + "行目）"];
}

function positionText(offset) {
    return positionParts(offset).join("　");
}

// 開始位置が一つに絞れるまでは候補を残す。最後の候補が消える一字が最初の誤り。
// 一度特定したらその位置から照合し続けるので、誤入力で別のアヤに飛ばない。
function inspect(letters) {
    if (anchor !== null) {
        let n = 0;
        while (n < letters.length && letters[n] === corpus.chars[anchor + n]) n++;
        return { n, count: 1, start: anchor };
    }
    let candidates = corpus.starts.get(letters[0]) || [];
    let n = candidates.length ? 1 : 0;
    while (candidates.length > 1 && n < letters.length) {
        const next = candidates.filter(start => corpus.chars[start + n] === letters[n]);
        if (!next.length) break;
        candidates = next;
        n++;
    }
    if (candidates.length === 1) {
        const start = candidates[0];
        while (n < letters.length && letters[n] === corpus.chars[start + n]) n++;
        return { n, count: 1, start };
    }
    return { n, count: candidates.length, start: null };
}

// 句の検索には音だけを使うが、字下げの検査用に各音の直前の空白数を保持する。
// 改行前の空白を次の行の字下げに繰り入れない。全角・半角とも一字と数える。
function parseInput(text) {
    const letters = [];
    const gaps = [];
    let spaces = 0;
    for (const ch of foldKana(text)) {
        if (ch === " " || ch === "　" || ch === "\t") spaces++;
        else if (/\s/u.test(ch)) spaces = 0;
        else {
            gaps.push(spaces);
            letters.push(ch);
            spaces = 0;
        }
    }
    gaps.push(spaces);
    return { letters, gaps };
}

function indentError(start, matched, letters, gaps) {
    for (let i = 0; i <= matched; i++) {
        const offset = start + i;
        const needed = corpus.indents.get(offset);
        if (!needed) continue;
        // 必要な空白が足りない段階では、次のかなが入力されるまで待つ。
        if (gaps[i] <= needed && (i === letters.length || gaps[i] === needed)) continue;
        const s = locate(offset);
        const location = s.title + "　" + s.page + "・" + s.row + "行目";
        const message = location + "　行頭の空白は" + needed + "字です。" +
            (gaps[i] < needed ? "「" + corpus.chars[offset] + "」の前に空白を" +
                (needed - gaps[i]) + "字入れてください。" : "空白を" + (gaps[i] - needed) + "字減らしてください。");
        return { index: i, message };
    }
    return null;
}

function readSaved(key) {
    try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
}

function save() {
    const segment = anchor === null ? null : locate(anchor);
    // 本文データの前方に追加があっても、別のアヤを指さないように保存する。
    const place = segment && { file: segment.file, line: segment.ayaLine, half: segment.half,
        column: anchor - segment.offset, first: corpus.chars[anchor] };
    try { localStorage.setItem(storageKey, JSON.stringify({ place, draft: input.value })); } catch {}
}

function restore() {
    const saved = readSaved(storageKey);
    if (saved) {
        input.value = typeof saved.draft === "string" ? saved.draft : "";
        const p = saved.place;
        if (p && Number.isInteger(p.column) && p.column >= 0) {
            const s = corpus.segments.find(s => s.file === p.file && s.ayaLine === p.line && s.half === p.half);
            if (s && s.offset + p.column < corpus.chars.length && locate(s.offset + p.column) === s &&
                corpus.chars[s.offset + p.column] === p.first) anchor = s.offset + p.column;
        }
    } else {
        const old = readSaved("hotsuma-recitation-v1");
        if (typeof old?.draft === "string") input.value = old.draft;
        if (Number.isInteger(old?.drill?.next)) anchor = corpus.rows.get(old.file)?.[old.drill.next] ?? null;
        if (anchor !== null && anchor >= corpus.chars.length) anchor = null;
    }
}

// 入力と正解を別々の行に置く。入力された文字はテキストとして扱い、括弧内だけを強調する。
function hintLine(className, before, letter, after) {
    const line = document.createElement("span");
    line.className = className;
    const strong = document.createElement("strong");
    strong.textContent = letter;
    line.append(before + "「", strong, "」" + after);
    return line;
}

function render(preview = false) {
    let text = input.value;
    if (preview) {
        // IMEでかなになる前のローマ字は判定を保留する。変換中の候補では開始位置を固定しない。
        text = text.slice(0, input.selectionEnd).replace(/[a-zA-ZＡ-Ｚａ-ｚ]+$/u, "");
    }
    const { letters, gaps } = parseInput(text);
    let position = anchor === null ? "全アヤから入力箇所を探します" : "開始位置　" + positionText(anchor);
    let error = "";
    const hintLines = [];
    if (letters.length || anchor !== null) {
        const { n, count, start } = inspect(letters);
        if (start !== null) {
            if (!preview) anchor = start;
            position = (n ? "現在地　" : "開始位置　") + positionText(start + Math.max(0, n - 1));
        } else {
            position = count ? "開始位置の候補 " + count + "か所" : "開始位置を特定できません";
        }
        const indent = start === null ? null : indentError(start, n, letters, gaps);
        if (indent) {
            error = indent.message;
            position = indent.index ? "現在地　" + positionText(start + indent.index - 1)
                : "開始位置　" + positionText(start);
        } else if (n < letters.length) {
            const before = "入力の" + (n + 1) + "文字目";
            const typed = letters[n];
            let after;
            let correction;
            if (start === null) after = "で一致する箇所がなくなりました。";
            else if (start + n === corpus.chars.length) after = "。ここで本文が終わります。";
            else {
                const offset = start + n;
                const [page, column] = positionParts(offset);
                after = "　" + page;
                correction = { before: column + "の原文は", letter: corpus.chars[offset] };
            }
            error = before + "「" + typed + "」" + after;
            if (correction) error += correction.before + "「" + correction.letter + "」です。";
            if (byId("liveHint").textContent !== error) {
                hintLines.push(hintLine("hint-input", before, typed, after));
                if (correction) hintLines.push(hintLine("hint-source", correction.before, correction.letter, "です。"));
            }
        }
    }
    byId("position").textContent = position;
    const hint = byId("liveHint");
    if (hintLines.length) hint.replaceChildren(...hintLines);
    else if (hint.textContent !== error) hint.textContent = error;
    input.setAttribute("aria-invalid", String(Boolean(error)));
    byId("repeat").disabled = anchor === null;
}

function restart(same) {
    if (!same) anchor = null;
    input.value = "";
    render();
    save();
    input.focus();
}

input.addEventListener("compositionstart", () => { composing = true; });
input.addEventListener("compositionend", () => {
    composing = false;
    render();
    save();
});
input.addEventListener("input", event => {
    const preview = composing || event.isComposing;
    render(preview);
    if (!preview) save();
});
byId("repeat").addEventListener("click", () => restart(true));
byId("clear").addEventListener("click", () => restart(false));

async function getJson(path) {
    const response = await fetch(path);
    if (!response.ok) throw Error(path + " を取得できません");
    return response.json();
}

async function openCorpus() {
    const retry = byId("retry");
    retry.hidden = true;
    try {
        const list = await getJson("./data/aya-list.json");
        const entries = [];
        // 6件ずつ取得し、読み込みの完了順にかかわらず本文は一覧の順に連結する。
        for (let i = 0; i < list.length; i += 6) {
            byId("position").textContent = "本文を読み込んでいます　" + i + " / " + list.length;
            entries.push(...await Promise.all(list.slice(i, i + 6).map(async aya => ({
                aya, data: await getJson("./data/" + aya.file)
            }))));
        }
        corpus = buildCorpus(entries);
        restore();
        input.disabled = byId("clear").disabled = false;
        render();
    } catch (error) {
        byId("position").textContent = "本文を読み込めませんでした。" + error.message;
        retry.hidden = false;
    }
}

byId("retry").addEventListener("click", openCorpus);
openCorpus();
if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => navigator.serviceWorker.register("./service-worker.js").catch(console.error));
}
