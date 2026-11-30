const byId = id => document.getElementById(id);
const ayaSelect = byId("ayaSelect");
const inputText = byId("inputText");
const checkButton = byId("checkButton");
const clearButton = byId("clearButton");
const status = byId("status");
const positionInfo = byId("positionInfo");
const userResult = byId("userResult");
const pageSelect = byId("pageSelect");
const lineSelect = byId("lineSelect");

// アヤ名と行番号を一緒に保存し、別のアヤに同じ行番号を適用しないようにする。
// 行番号は内部では0始まり、画面では各ページの先頭を1行目とする。
const storageKey = "hotsuma-recitation-v1";
let pages = [];
let targetLines = [];
let locations = [];
let currentFile = "";
let normalPosition = 0;
let drill = null;
let loadNumber = 0;
let lastEnter = 0;
let composingText = false;
let reference = "";
let lineOffsets = [];

function readSession() {
    try {
        return JSON.parse(localStorage.getItem(storageKey)) || {};
    } catch {
        return {};
    }
}

function saveSession() {
    if (!currentFile) return;
    try {
        localStorage.setItem(storageKey, JSON.stringify({
            file: currentFile, normalPosition, drill, draft: inputText.value
        }));
    } catch {
        // 保存が制限された端末でも、この画面での判定は続けられる。
    }
}

function setReady(ready) {
    for (const control of [inputText, checkButton, clearButton, pageSelect,
        lineSelect, byId("startDrill"), byId("setEnd"), byId("endDrill")]) {
        control.disabled = !ready;
    }
}

async function fetchJson(path) {
    const response = await fetch(path);
    if (!response.ok) throw new Error(path + " を読み込めません");
    return response.json();
}

async function initialize() {
    setReady(false);
    try {
        const list = await fetchJson("./data/aya-list.json");
        const saved = readSession();
        for (const aya of list) {
            ayaSelect.add(new Option(aya.title || aya.id || aya.file, aya.file));
        }
        if (!list.length) throw new Error("アヤの一覧が空です");
        ayaSelect.value = list.some(aya => aya.file === saved.file) ? saved.file : list[0].file;
        await loadAya(ayaSelect.value);
    } catch (error) {
        showError(error);
    }
}

async function loadAya(file) {
    // 読み込みの遅いアヤが後から到着しても、最後に選んだアヤを表示する。
    const number = ++loadNumber;
    setReady(false);
    currentFile = "";
    drill = null;
    inputText.value = "";
    lastEnter = 0;
    byId("rangeBox").open = false;
    byId("endDrill").hidden = byId("setEnd").hidden = true;
    pageSelect.replaceChildren();
    lineSelect.replaceChildren();
    clearResult();
    byId("practiceInfo").textContent = "読み込み中…";
    try {
        const data = await fetchJson("./data/" + file);
        if (number !== loadNumber) return;
        targetLines = [];
        pages = [];
        locations = [];
        for (const entry of Array.isArray(data) ? data : [data]) {
            const rows = entry.行 ?? entry.lines ?? [];
            const lines = Array.isArray(rows) ? rows : [rows];
            if (!lines.length) continue;
            const page = pages.length;
            const name = entry.ページ || "第" + (page + 1) + "ページ";
            pages.push({ name, start: targetLines.length, lines });
            lines.forEach((line, row) => {
                targetLines.push(line);
                locations.push({ page, row });
            });
            pageSelect.add(new Option(name, String(page)));
        }
        if (!targetLines.length) throw new Error("本文がありません");
        indexText();
        const stored = readSession();
        const saved = stored.file === file ? stored : {};
        normalPosition = validLine(saved.normalPosition) ? saved.normalPosition : 0;
        const range = saved.drill;
        if (range && validLine(range.start) && validLine(range.end) &&
            range.start <= range.end && Number.isInteger(range.next) &&
            range.next >= range.start && range.next <= range.end) {
            drill = { start: range.start, end: range.end, next: range.next };
        }
        inputText.value = typeof saved.draft === "string" ? saved.draft : "";
        currentFile = file;
        setReady(true);
        updatePosition();
        refreshLive();
        saveSession();
    } catch (error) {
        if (number !== loadNumber) return;
        byId("practiceInfo").textContent = "";
        showError(error);
    }
}

function validLine(index) {
    return Number.isInteger(index) && index >= 0 && index < targetLines.length;
}

function label(index) {
    const { page, row } = locations[index];
    return pages[page].name + "・" + (row + 1) + "行目";
}

function fillLines() {
    const page = pages[Number(pageSelect.value)];
    lineSelect.replaceChildren();
    page.lines.forEach((text, i) => {
        lineSelect.add(new Option((i + 1) + "行目　" + text, String(page.start + i)));
    });
}

function updatePosition() {
    const index = drill ? drill.next : normalPosition;
    pageSelect.value = String(locations[index].page);
    fillLines();
    lineSelect.value = String(index);
    byId("practiceInfo").textContent = drill
        ? "特訓範囲　" + label(drill.start) + " ～ " + label(drill.end) + "　｜　次の入力　" + label(index)
        : "通常の暗唱　" + label(index);
    byId("setEnd").hidden = byId("endDrill").hidden = !drill;
}

function clearResult() {
    showLive("");
    for (const el of [status, positionInfo, userResult]) el.textContent = "";
}

function resetInput() {
    inputText.value = "";
    lastEnter = 0;
    clearResult();
    saveSession();
    inputText.focus();
}

function switchMode(range) {
    drill = range;
    byId("rangeBox").open = false;
    updatePosition();
    resetInput();
}

byId("startDrill").addEventListener("click", () => {
    const start = Number(lineSelect.value);
    switchMode({ start, end: Math.min(start + 3, targetLines.length - 1), next: start });
});

byId("setEnd").addEventListener("click", () => {
    const end = Number(lineSelect.value);
    if (end < drill.start) {
        status.textContent = "終了行は開始行以降を選んでください。";
        return;
    }
    switchMode({ start: drill.start, end, next: drill.start });
});

byId("endDrill").addEventListener("click", () => switchMode(null));
pageSelect.addEventListener("change", fillLines);
ayaSelect.addEventListener("change", () => loadAya(ayaSelect.value));
inputText.addEventListener("compositionstart", () => {
    composingText = true;
    lastEnter = 0;
});
inputText.addEventListener("compositionend", () => {
    composingText = false;
    refreshLive();
    saveSession();
});
inputText.addEventListener("input", event => {
    for (const el of [status, positionInfo, userResult]) el.textContent = "";
    refreshLive(composingText || event.isComposing);
    if (!composingText && !event.isComposing) saveSession();
});
clearButton.addEventListener("click", resetInput);
checkButton.addEventListener("click", compareText);

// 日本語変換を確定するEnterは、判定用の二度押しに数えない。
inputText.addEventListener("keydown", event => {
    if (event.key !== "Enter" || event.isComposing || event.keyCode === 229) {
        lastEnter = 0;
        return;
    }
    if (event.repeat) return;
    const now = Date.now();
    if (lastEnter && now - lastEnter <= 700) {
        event.preventDefault();
        lastEnter = 0;
        compareText();
    } else {
        lastEnter = now;
    }
});

// 原文はアヤを開いたときに一度だけ正規化する。各行の開始位置を控え、
// 入力のたびに本文の複製や編集距離表を作らず、最初に違う文字まで照合する。
function indexText() {
    const lines = targetLines.map(normalizeForCompare);
    lineOffsets = [];
    let offset = 0;
    for (const line of lines) {
        lineOffsets.push(offset);
        offset += line.length + 1;
    }
    reference = lines.join("\n") + "\n";
}

function describeChar(ch) {
    if (ch === " ") return "空白";
    if (ch === "\n") return "改行";
    return "「" + ch + "」";
}

// 通常はどの行からでも始められる。同じ書き出しがある間は候補を残す。
// 特訓では指定した行に固定し、別の行と一致しても正解にしない。
function inspectInput(input, submitting = false) {
    const first = drill ? drill.next : 0;
    const last = drill ? drill.next : targetLines.length - 1;
    const limit = drill && drill.end + 1 < targetLines.length
        ? lineOffsets[drill.end + 1] : reference.length;
    let best = -1;
    let start = first;
    const options = new Set();
    let exactLine = -1;
    for (let i = first; i <= last; i++) {
        const base = lineOffsets[i];
        let n = 0;
        while (n < input.length && base + n < limit && input[n] === reference[base + n]) n++;
        if (n < best) continue;
        if (n > best) {
            best = n;
            start = i;
            options.clear();
        }
        const next = base + n < limit ? reference[base + n] : "";
        options.add(next);
        if (n === input.length && next === "\n" && exactLine < 0) exactLine = i;
    }
    if (best === input.length && (!submitting || exactLine >= 0)) {
        return { start: exactLine >= 0 ? exactLine : start, error: "" };
    }
    const prefix = input.slice(0, best).split("\n");
    const where = "入力の" + prefix.length + "行目・" + (Array.from(prefix.at(-1)).length + 1) + "文字目";
    const typed = best < input.length ? "入力は" + describeChar(input[best]) + "。" : "行の途中です。";
    let message;
    if (options.size === 1) {
        const [next] = options;
        message = next ? typed + " 原文は" + describeChar(next) + "です。" : "ここで範囲が終わります。";
    } else {
        message = typed + " ここまでの書き出しに合う行を確認してください。";
    }
    return { start, error: where + "　" + message };
}

function showLive(message) {
    const hint = byId("liveHint");
    if (hint.textContent !== message) hint.textContent = message;
    inputText.setAttribute("aria-invalid", message ? "true" : "false");
}

function refreshLive(composing = false) {
    let input = inputText.value;
    if (composing) {
        // 未確定のかなも照合する。変換途中のローマ字（例：「かn」のn）で
        // 誤りを知らせないよう、カーソル直前の未変換部分は次の入力まで保留する。
        input = input.slice(0, inputText.selectionEnd).replace(/[a-zA-ZＡ-Ｚａ-ｚ]+$/u, "");
    }
    showLive(currentFile && input ? inspectInput(normalizeForCompare(input)).error : "");
}

function compareText() {
    if (!currentFile || composingText) return;
    clearResult();
    // 二度押しの最初のEnterが入れた末尾の改行は判定の区切りとして扱う。
    const input = normalizeForCompare(inputText.value.replace(/\n$/, ""));
    if (!input.trim()) {
        status.innerHTML = '<span class="ng">入力が空です</span>';
        return;
    }
    const { start, error } = inspectInput(input, true);
    positionInfo.textContent = "判定位置：" + label(start);
    status.innerHTML = error ? '<span class="ng">差異あり</span>' : '<span class="ok">OK</span>';
    if (error) {
        showLive(error);
        // 一文字抜けただけで、それ以降をすべて誤りとして表示することを避ける。
        return;
    }
    userResult.textContent = inputText.value.replace(/\n$/, "");
    if (!drill) {
        normalPosition = start;
    } else {
        const next = start + input.split("\n").length;
        drill.next = next > drill.end ? drill.start : next;
        if (next > drill.end) positionInfo.textContent += "　範囲の先頭に戻りました。";
        inputText.value = "";
        inputText.focus();
    }
    updatePosition();
    saveSession();
}

function normalizeForCompare(str) {
    return String(str)
        .replaceAll("　", " ")
        .replace(/[ァ-ン]/g, ch =>
            String.fromCharCode(
                ch.charCodeAt(0) - 0x60
            )
        );
}

function escapeHtml(str) {
    return String(str)
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;");
}

function showError(error) {
    status.innerHTML =
        `<span class="ng">エラー: ${escapeHtml(error.message)}</span>`;

    console.error(error);
}

initialize();

// PWAをサブフォルダーに配置した場合も、同じ階層のService Workerを使う。
if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
        navigator.serviceWorker.register("./service-worker.js").catch(console.error);
    });
}
