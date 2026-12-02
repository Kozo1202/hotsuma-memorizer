"use strict";
const byId = id => document.getElementById(id);
const input = byId("inputText");
const storageKey = "hotsuma-recitation-free-v1";
let corpus;
let anchor = null;
let composing = false;
let previousPractice = null;

// 一致位置は照合用の通し番号で扱い、画面に出すときだけ原文の位置に戻す。
// Array.fromで数えるので、補助漢字なども一文字として位置を数える。
function foldKana(value) {
    return value.normalize("NFC").replace(/[ァ-ヶヽヾ]/g,
        ch => String.fromCharCode(ch.charCodeAt(0) - 0x60));
}

// 各文字の手前にある空白と改行を順序どおり保持する。CRLFは一回の改行とする。
function parseText(text) {
    const letters = [], gaps = [], inputOffsets = [];
    let gap = "", offset = 0;
    for (const ch of foldKana(text).replace(/\r\n?/g, "\n")) {
        if (ch === "\n") gap += "\n";
        else if (ch === " " || ch === "　" || ch === "\t") gap += " ";
        else {
            gaps.push(gap);
            inputOffsets.push(offset);
            letters.push(ch);
            gap = "";
        }
        offset++;
    }
    gaps.push(gap);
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
        let textLineCount = 0;
        const ayaRows = [];
        rows.set(aya.file, ayaRows);
        for (const [pageIndex, page] of (Array.isArray(data) ? data : [data]).entries()) {
            const source = page.行 ?? page.lines;
            if (!Array.isArray(source) && typeof source !== "string") throw Error(aya.file + " の行を読み取れません");
            for (const [row, line] of (Array.isArray(source) ? source : [source]).entries()) {
                if (typeof line !== "string") throw Error(aya.file + " に文字列以外の行があります");
                lines.push(line);
                ayaRows.push(offset);
                // 空行も照合用の原文に残す。通算行番号は本文のある行だけで数える。
                if (!/[^ \t\r\n\u3000]/u.test(line)) continue;
                textLineCount++;
                const split = /[ \t\u3000]+/.exec(line);
                const halves = split ? [line.slice(0, split.index), line.slice(split.index + split[0].length)] : [line];
                if (split?.index === 0 && halves[1].length) indents.set(offset, split[0].length);
                halves.forEach((part, half) => {
                    const size = parseText(part).letters.length;
                    if (!size) return;
                    segments.push({ offset, file: aya.file, title, page: page.ページ || String(pageIndex + 1),
                        row: row + 1, ayaLine: textLineCount, sourceLine: ayaRows.length, half });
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
    const maxGap = gaps.reduce((max, gap) => Math.max(max, gap.slice(gap.lastIndexOf("\n") + 1).length), 0);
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
function compareAt(start, parsed, skipLetter = -1) {
    const { letters, gaps, inputOffsets } = parsed;
    for (let i = 0; i <= letters.length; i++) {
        const at = start + i;
        const raw = corpus.gaps[at];
        const typed = gaps[i];
        // 自由開始の最初の一字には、前の行を終える改行を要求しない。
        let expected = raw;
        if (i === 0) {
            expected = corpus.indents.has(start) || typed.length
                ? raw.slice(raw.lastIndexOf("\n") + 1) : "";
        }
        let j = 0;
        while (j < typed.length && typed[j] === expected[j]) j++;
        // 末尾までの正しい途中入力（行末でEnterを一度押した段階など）は受け付ける。
        if (j < typed.length || (i < letters.length && j < expected.length)) {
            const want = expected[j], got = typed[j];
            let reason;
            if (got === "\n") reason = want === " " ? "改行の前に原文どおり空白を入れてください。" : "余分な改行です。ここで押したEnterを一つ削除してください。";
            else if (want === "\n") reason = "ここは原文の行末です。次の行の前で改行してください。";
            else if (got === " ") reason = "余分な空白が1字以上あります。";
            else reason = "空白を" + expected.slice(j).match(/^ +/)[0].length + "字入れてください。";
            return { n: i, score: inputOffsets[i] - typed.length + j, reason, at };
        }
        if (i === letters.length || (i !== skipLetter && letters[i] !== corpus.chars[at])) {
            return { n: i, score: inputOffsets[i], at };
        }
    }
}

// 開始位置が未確定で完全一致しない場合は、一字だけ直せば入力全体が合う箇所を探す。
// 一字違いなら先頭二字の少なくとも一方は一致する。空白と改行は通常どおり照合する。
function findSingleCorrection(parsed) {
    const { letters } = parsed;
    if (letters.length < 3) return null;
    const starts = new Set(corpus.starts.get(letters[0]));
    for (const offset of corpus.starts.get(letters[1]) || []) {
        if (offset > 0) starts.add(offset - 1);
    }

    let result = null;
    for (const start of starts) {
        if (start + letters.length > corpus.chars.length) continue;
        const mismatch = compareAt(start, parsed);
        if (mismatch.reason || mismatch.n === letters.length) continue;
        const full = compareAt(start, parsed, mismatch.n);
        if (full.reason || full.n !== letters.length) continue;

        const expected = corpus.chars[start + mismatch.n];
        if (!result) {
            result = { ...mismatch, start, count: 1, expected, provisional: true };
        } else {
            result.count++;
            result.start = null;
            if (result.n !== mismatch.n || result.expected !== expected) result.uncertain = true;
        }
    }
    return result;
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
    if (!best.reason && best.n < parsed.letters.length) {
        const correction = findSingleCorrection(parsed);
        if (correction) return correction;
    }
    return { ...best, start: winner, count, provisional: candidates.length > 1 || Boolean(best.reason) || best.n !== parsed.letters.length };
}

function readSaved(key) {
    try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
}

function save() {
    const segment = anchor === null ? null : locate(anchor);
    // 本文データの前方に追加があっても、別のアヤを指さないように保存する。
    // 保存形式の line は、旧版と同じく空行を含む元データの行番号とする。
    const place = segment && { file: segment.file, line: segment.sourceLine, half: segment.half,
        column: anchor - segment.offset, first: corpus.chars[anchor] };
    try { localStorage.setItem(storageKey, JSON.stringify({ place, draft: input.value })); } catch {}
}

function restore() {
    const saved = readSaved(storageKey);
    if (saved) {
        input.value = typeof saved.draft === "string" ? saved.draft : "";
        const p = saved.place;
        if (p && Number.isInteger(p.column) && p.column >= 0) {
            const s = corpus.segments.find(s => s.file === p.file && s.sourceLine === p.line && s.half === p.half);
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

function render() {
    const parsed = parseText(input.value);
    const { letters } = parsed;
    let position = anchor === null ? "全アヤから入力箇所を探します" : "開始位置　" + positionText(anchor);
    let error = "";
    const hintLines = [];
    let unresolvedCorrection = false;
    let guidance = "続きは、そのまま入力してください。次の行へは、入力欄で改行します。";
    if (letters.length || anchor !== null) {
        const { n, count, start, reason, at, provisional, expected, uncertain } = inspect(parsed);
        if (start !== null) {
            if (!provisional) anchor = start;
            position = (n ? "現在地　" : "開始位置　") + positionText(start + Math.max(0, n - 1));
        } else {
            position = count ? "開始位置の候補 " + count + "か所" : "開始位置を特定できません";
        }
        if (anchor === null && count > 0) guidance = "もう少し続きを入力してください。";
        if (uncertain) {
            unresolvedCorrection = true;
            error = "原文と一字違う候補が複数あり、直す文字をまだ特定できません。";
        } else if (reason) {
            if (start === null) error = "この位置の字配りが原文と一致しません。" + reason;
            else {
                const place = at < corpus.chars.length ? positionText(at) + "の前" : "本文の末尾";
                error = place + "　" + reason;
            }
        } else if (n < letters.length) {
            const before = "入力の" + (parsed.inputOffsets[n] + 1) + "文字目";
            const typed = letters[n];
            let after;
            let correction;
            if (start === null && expected !== undefined) {
                after = "　開始位置の候補 " + count + "か所";
                correction = { before: "どの候補でも原文は", letter: expected };
            } else if (start === null) after = "で一致する箇所がなくなりました。";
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
    if (anchor === null && parsed.gaps[0].includes("\n")) {
        error = "入力の先頭に余分な改行があります。最初の行から入力してください。";
    } else if (!letters.length && anchor === null && parsed.gaps[0].length > corpus.maxGap) {
        error = "原文のどの箇所よりも空白が多く入力されています。";
    }
    byId("position").textContent = position;
    const hint = byId("liveHint");
    if (hintLines.length) hint.replaceChildren(...hintLines);
    else if (hint.textContent !== error) hint.textContent = error;
    input.setAttribute("aria-invalid", String(Boolean(error)));
    const hasInput = input.value.length > 0;
    if (!hasInput) {
        if (anchor !== null) guidance = "同じところから、もう一度入力してください。";
        else guidance = previousPractice ? "練習したい句を入力してください。今のアヤからも、別のアヤからも始められます。" : "覚えている句を入力してください。";
    } else if (unresolvedCorrection) {
        guidance = "覚えている続きを入力すると、候補を絞れます。";
    } else if (error) {
        guidance = "入力欄の上に示したところを直してください。";
    }
    const guide = byId("guidance");
    if (guide.textContent !== guidance) guide.textContent = guidance;
    byId("actions").hidden = !hasInput && anchor === null;
    byId("clear").disabled = !hasInput && anchor === null;
    byId("repeat").disabled = !hasInput || anchor === null;

    // 本人がすでに入力した最初の行だけを例示する。練習を戻した直後に原文を先回りして表示しない。
    const firstLine = input.value.split("\n", 1)[0].trim();
    const excerpt = Array.from(firstLine).slice(0, 16).join("");
    let help = "入力欄を空にして、今回の書き出しから練習します。";
    if (anchor === null) help = "書き出しの位置が決まると使えます。";
    else if (excerpt && !error) help = "入力欄を空にして、「" + excerpt + (excerpt === firstLine ? "" : "…") + "」から練習します。";
    byId("repeatHelp").textContent = help;
    byId("undo").hidden = previousPractice === null;
}

function restart(same) {
    // 空欄のまま別の練習に切り替えた場合も、直前まで書いていた文章に戻せるようにする。
    if (!previousPractice || input.value) {
        previousPractice = { anchor, draft: input.value, start: input.selectionStart, end: input.selectionEnd };
    }
    if (!same) anchor = null;
    input.value = "";
    render();
    save();
    input.focus();
}

function undoRestart() {
    if (!previousPractice) return;
    const { anchor: savedAnchor, draft, start, end } = previousPractice;
    previousPractice = null;
    anchor = savedAnchor;
    input.value = draft;
    render();
    save();
    input.focus();
    input.setSelectionRange(start, end);
}

function commitInput() {
    if (input.value) previousPractice = null;
    render();
    save();
}

// IMEの未確定文字（「ゑ」を選ぶ前の「え」など）は照合にも下書き保存にも使わない。
function clearFeedback() {
    byId("liveHint").textContent = "";
    input.setAttribute("aria-invalid", "false");
}

input.addEventListener("compositionstart", () => {
    composing = true;
    clearFeedback();
});
input.addEventListener("compositionend", () => {
    composing = false;
    commitInput();
});
input.addEventListener("input", event => {
    if (composing) return;
    if (event.isComposing) {
        clearFeedback();
        return;
    }
    commitInput();
});
byId("undo").addEventListener("click", undoRestart);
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
