// 画面・スクリプト・スタイルの版をそろえて保存する。URLは登録先を基準に解決する。
const CACHE_NAME = "woshite-offline-v17";
const CORE_FILES = [
    "./", "./index.html", "./style.css?v=14", "./app.js?v=15",
    "./manifest.webmanifest", "./data/aya-list.json"
];
const ICONS = ["./icons/hotsuma-icon-192.png", "./icons/hotsuma-icon-512.png"];

async function installFiles() {
    const cache = await caches.open(CACHE_NAME);
    const fresh = path => new Request(new URL(path, self.registration.scope), { cache: "reload" });
    await cache.addAll(CORE_FILES.map(fresh));

    // 第19アヤのようにファイル名に枝番があるものも、実際の一覧に従う。
    const response = await cache.match(fresh("./data/aya-list.json"));
    const list = await response.json();
    for (const path of [...ICONS, ...list.map(aya => "./data/" + aya.file)]) {
        try {
            await cache.add(fresh(path));
        } catch (error) {
            // 個別の本文を取得できなかった場合は、次にオンラインで開いたときに保存する。
            console.warn("事前保存できませんでした", path, error);
        }
    }
    await self.skipWaiting();
}

self.addEventListener("install", event => event.waitUntil(installFiles()));

self.addEventListener("activate", event => {
    event.waitUntil((async () => {
        const keys = await caches.keys();
        await Promise.all(keys.filter(key => key.startsWith("woshite-offline-v") && key !== CACHE_NAME)
            .map(key => caches.delete(key)));
        await self.clients.claim();
    })());
});

self.addEventListener("fetch", event => {
    const request = event.request;
    if (request.method !== "GET" || !request.url.startsWith(self.registration.scope)) return;
    event.respondWith((async () => {
        const cache = await caches.open(CACHE_NAME);
        let response;
        try {
            response = await fetch(request);
        } catch (error) {
            const stored = await cache.match(request);
            if (stored) return stored;
            if (request.mode === "navigate") {
                const index = await cache.match(new URL("index.html", self.registration.scope));
                if (index) return index;
            }
            throw error;
        }
        if (response.ok) {
            try {
                await cache.put(request, response.clone());
            } catch (error) {
                console.warn("保存できませんでした", request.url, error);
            }
        }
        return response;
    })());
});
