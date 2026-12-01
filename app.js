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

// 空白の幅だけをそろえる。空白の位置と個数は本文・入力の両方に保持する。
// 改行は自由だが、前行の末尾に打った空白で次行の字下げを代用しない。
function parseText(text) {
    const letters = [], gaps = [], inputOffsets = [];
    let count = 0, afterBreak = 0, hasBreak = false, offset = 0;
    for (const ch of foldKana(text)) {
        if (ch === "\n" || ch === "\r") {
            hasBreak = true;
            afterBreak = 0;
            continue;
        }
        if (ch === " " || ch === "　" || ch === "\t") {
            count++;
            afterBreak++;
        } else {
            gaps.push({ count, hasBreak, afterBreak });
            inputOffsets.push(offset);
            letters.push(ch);
            count = afterBreak = 0;
            hasBreak = false;
        }
        offset++;
    }
    gaps.push({ count, hasBreak, afterBreak });
    inputOffsets.push(offset);
    return { letters, gaps, inputOffsets };
}

function buildCorpus(entries) {
    const segments = [], lines = [], starts = new Map(), rows = new Map();
    const indents = new Map();
    let offset = 0;
    for (const { aya, data } of entries) {
        const match = /aya(\d+)([^.]*)/i.exec(aya.file);
        const fallback = match ? "第" + Number(match[1]) + "アヤ" + match[2] : aya.file;
        const name = String(aya.title || aya.id || "");
        const title = !name || name === fallback ? fallback : fallback + "（" + name + "）";
        const ayaRows = [];
        rows.set(aya.file, ayaRows);
        for (const [pageIndex, page] of (Array.isArray(data) ? data : [data]).entries()) {
            const source = page.行 ?? page.lines;
            if (!Array.isArray(source) && typeof source !== "string") throw Error(aya.file + " の行を読み取れません");
            for (const [row, line] of (Array.isArray(source) ? source : [source]).entries()) {
                if (typeof line !== "string") throw Error(aya.file + " に文字列以外の行があります");
                lines.push(line);
                ayaRows.push(offset);
                const split = /[ \t\u3000]+/.exec(line);
                const halves = split ? [line.slice(0, split.index), line.slice(split.index + split[0].length)] : [line];
                if (split?.index === 0 && halves[1].length) indents.set(offset, split[0].length);
                halves.forEach((part, half) => {
                    const size = parseText(part).letters.length;
                    if (!size) return;
                    segments.push({ offset, file: aya.file, title, page: page.ページ || String(pageIndex + 1),
                        row: row + 1, ayaLine: ayaRows.length, half });
                    offset += size;
                });
            }
        }
    }
    const { letters: chars, gaps } = parseText(lines.join("\n"));
    if (!chars.length) throw Error("照合する本文がありません");
    chars.forEach((ch, i) => {
        if (!starts.has(ch)) starts.set(ch, []);
        starts.get(ch).push(i);
    });
    const maxGap = gaps.reduce((max, gap) => Math.max(max, gap.count), 0);
    return { chars, segments, starts, rows, gaps, indents, maxGap };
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

// 開始位置が不明な間は、文字と空白が最も長く一致した候補を残す。
// 途中の句から開始するときは、その手前の段の区切りを打つ必要はない。
// ただし行頭の字下げは、以前の版と同様に最初から判定する。
function compareAt(start, parsed) {
    const { letters, gaps, inputOffsets } = parsed;
    for (let i = 0; i <= letters.length; i++) {
        const at = start + i;
        const raw = corpus.gaps[at];
        const typed = gaps[i];
        let need = raw.count;
        if (i === 0) need = corpus.indents.get(start) ?? (typed.count ? raw.count : 0);
        let reason = "";
        const misplaced = raw.hasBreak && typed.hasBreak &&
            (typed.count - typed.afterBreak !== Math.max(0, need - raw.afterBreak));
        if (misplaced) reason = "改行の前後の空白を確認してください。";
        else if (typed.count > need) reason = "余分な空白が" + (typed.count - need) + "字あります。";
        else if (i < letters.length && typed.count < need) reason = "空白を" + (need - typed.count) + "字入れてください。";
        if (reason) {
            const score = inputOffsets[i] - typed.count + Math.min(typed.count, need);
            return { n: i, score, reason, at, need };
        }
        if (i === letters.length || letters[i] !== corpus.chars[at]) {
            return { n: i, score: inputOffsets[i], at };
        }
    }
}

function inspect(parsed) {
    if (anchor !== null) return { ...compareAt(anchor, parsed), count: 1, start: anchor };
    // 空白を落とした一字だけで、別の箇所に固定しない。まず読みの続きを手掛かりにし、
    // 同じ読みが残る場合だけ空白の一致度で候補を絞る。
    let candidates = corpus.starts.get(parsed.letters[0]) || [];
    for (let i = 1; candidates.length > 1 && i < parsed.letters.length; i++) {
        const next = candidates.filter(start => corpus.chars[start + i] === parsed.letters[i]);
        if (!next.length) break;
        candidates = next;
    }
    let best = { n: 0, score: -1 }, count = 0, winner = null;
    for (const start of candidates) {
        const match = compareAt(start, parsed);
        if (match.score > best.score) {
            best = match;
            count = 1;
            winner = start;
        } else if (match.score === best.score) {
            // 末尾の空白まで正しく入力済みの候補を、同点の不一致より優先する。
            const valid = !match.reason && match.n === parsed.letters.length;
            const bestValid = !best.reason && best.n === parsed.letters.length;
            if (bestValid && !valid) continue;
            if (valid && !bestValid) {
                best = match;
                count = 0;
            }
            count++;
            winner = count === 1 ? start : null;
        }
    }
    return { ...best, start: winner, count, provisional: candidates.length > 1 };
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
    const parsed = parseText(text);
    const { letters } = parsed;
    let position = anchor === null ? "全アヤから入力箇所を探します" : "開始位置　" + positionText(anchor);
    let error = "";
    const hintLines = [];
    if (letters.length || anchor !== null) {
        const { n, count, start, reason, at, need, provisional } = inspect(parsed);
        if (start !== null) {
            if (!preview && !provisional) anchor = start;
            position = (n ? "現在地　" : "開始位置　") + positionText(start + Math.max(0, n - 1));
        } else {
            position = count ? "開始位置の候補 " + count + "か所" : "開始位置を特定できません";
        }
        if (reason) {
            if (start === null) error = "この位置の空白が原文と一致しません。" + reason;
            else {
                const place = at < corpus.chars.length ? positionText(at) + "の前" : "本文の末尾";
                error = place + "の空白は" + need + "字です。" + reason;
            }
        } else if (n < letters.length) {
            const before = "入力の" + (parsed.inputOffsets[n] + 1) + "文字目";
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
    if (!letters.length && anchor === null && parsed.gaps[0].count > corpus.maxGap) {
        error = "原文のどの箇所よりも空白が多く入力されています。";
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
