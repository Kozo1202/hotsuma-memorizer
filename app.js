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
inputText.addEventListener("input", saveSession);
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

function compareText() {
    if (!currentFile) return;
    clearResult();
    const text = inputText.value.trimEnd();
    if (!text.trim()) {
        status.innerHTML = '<span class="ng">入力が空です</span>';
        return;
    }
    const userLines = text.split(/\r?\n/);
    // 通常は従来どおりアヤ全体から最も近い位置を探す。
    // 特訓は指定位置に固定し、別の箇所との偶然の一致では先に進めない。
    const start = drill ? drill.next : findBestStartLine(userLines);
    const limit = drill ? drill.end + 1 : targetLines.length;
    const end = Math.min(start + userLines.length, limit);
    const actual = normalizeForCompare(userLines.join("\n"));
    const expected = normalizeForCompare(targetLines.slice(start, end).join("\n"));
    const ok = actual === expected;
    status.innerHTML = ok ? '<span class="ok">OK</span>' : '<span class="ng">差異あり</span>';
    positionInfo.textContent = "判定位置：" + label(start);
    userResult.innerHTML = buildUserOnlyDiff(actual, expected).replace(/\n/g, "<br>");
    if (!drill) {
        normalPosition = start;
    } else if (ok) {
        // 判定結果は残し、次の入力欄だけを空にする。末尾に達したら同じ範囲を繰り返す。
        drill.next = end > drill.end ? drill.start : end;
        if (end > drill.end) positionInfo.textContent += "　範囲の先頭に戻りました。";
        inputText.value = "";
        inputText.focus();
    }
    updatePosition();
    saveSession();
}

function findBestStartLine(userLines) {
    let bestIndex = 0;
    let bestScore = Infinity;

    const userText =
        normalizeForCompare(
            userLines.join("\n")
        );

    for (let i = 0; i < targetLines.length; i++) {
        const candidateLines =
            targetLines.slice(
                i,
                i + userLines.length
            );

        const candidateText =
            normalizeForCompare(
                candidateLines.join("\n")
            );

        const score =
            levenshteinDistance(
                userText,
                candidateText
            );

        if (score < bestScore) {
            bestScore = score;
            bestIndex = i;
        }
    }

    return bestIndex;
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

function buildUserOnlyDiff(user, correct) {
    let html = "";

    const max =
        Math.max(
            user.length,
            correct.length
        );

    for (let i = 0; i < max; i++) {
        const u = user[i] || "";
        const c = correct[i] || "";

        if (u === c) {
            html += escapeHtml(u);

        } else if (u === "") {
            html +=
                `<span class="diff">□(<span style="color: green; font-weight: bold;">${escapeHtml(c)}</span>)</span>`;

        } else if (c === "") {
            html +=
                `<span class="diff">${escapeHtml(u)}(余分)</span>`;

        } else {
            html +=
                `<span class="diff">${escapeHtml(u)}(<span style="color: green; font-weight: bold;">${escapeHtml(c)}</span>)</span>`;
        }
    }

    return html;
}

function levenshteinDistance(a, b) {
    const m = a.length;
    const n = b.length;

    const dp =
        Array.from(
            { length: m + 1 },
            () => Array(n + 1).fill(0)
        );

    for (let i = 0; i <= m; i++) {
        dp[i][0] = i;
    }

    for (let j = 0; j <= n; j++) {
        dp[0][j] = j;
    }

    for (let i = 1; i <= m; i++) {
        for (let j = 1; j <= n; j++) {
            if (a[i - 1] === b[j - 1]) {
                dp[i][j] =
                    dp[i - 1][j - 1];
            } else {
                dp[i][j] =
                    Math.min(
                        dp[i - 1][j] + 1,
                        dp[i][j - 1] + 1,
                        dp[i - 1][j - 1] + 1
                    );
            }
        }
    }

    return dp[m][n];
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
