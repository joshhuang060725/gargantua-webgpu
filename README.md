# Gargantua — Beyond Eternity (WebGPU)

在瀏覽器裡即時光線追蹤的黑洞桌布：Schwarzschild 零測地線、Novikov–Thorne 吸積盤（黑體色溫＋都卜勒／重力頻移）、會反射黑洞的水面，以及一位朝黑洞走去的宇航員。可以輸出 4K / 8K PNG，也能輸出無縫循環影片。

## 桌布下載

不想自己渲染的話，可以直接下載成品（PNG，每像素 1024 次取樣）。點圖片開啟原始檔：

| 電腦 3840×2160 | iPad 橫向 3840×2880 | iPhone 1290×2796 |
|---|---|---|
| [![電腦桌布](wallpapers/preview/desktop.jpg)](wallpapers/gargantua_desktop_3840x2160.png) | [![iPad 桌布](wallpapers/preview/ipad.jpg)](wallpapers/gargantua_ipad_3840x2880.png) | [![iPhone 桌布](wallpapers/preview/iphone.jpg)](wallpapers/gargantua_iphone_1290x2796.png) |

動態桌布：[下載 4K 影片](https://github.com/joshhuang060725/gargantua-webgpu/releases/download/v1.0/gargantua_mac_wallpaper_loop_3840x2160.mp4)（16 秒無縫循環，無聲，81 MB）。macOS 需搭配第三方影片桌布 App。

## 執行

用 `serve.py` 啟動（除了靜態檔案，它也接收網頁上傳到 `renders/` 的輸出檔）：

    python3 serve.py 8791    # 然後開 http://localhost:8791

需要支援 WebGPU 的瀏覽器（Chrome / Edge / Safari 26+）。

## 功能

- **物理**：RK4 積分 Schwarzschild 光線（`src/shaders/common.wgsl`），靜止觀測者座標框架，盤面頻移 g = √(1−3/r)/(1−Ω·L)。
- **水面**：14 道波＋LEAN 粗糙度、GGX 微面元取樣、Fresnel 反射；宇航員腳邊有漣漪和行走尾跡。
- **循環模式**：相機跟著宇航員前進，波浪、步伐、星空旋轉都對齊循環週期，首尾無縫接合。
- **輸出**：漸進累積取樣，有 bloom、AgX 色調映射、白平衡；PNG 以分塊方式輸出，影片用 WebCodecs 編碼成 VP9 WebM。
- 參數存在網址 `#{...}` 裡，複製網址就能重現同一個畫面。按 H 隱藏介面。

## 無介面批次輸出

網址加上查詢參數後，網頁會自動開始輸出（搭配 headless Chrome 使用）：

    index.html?auto=png&w=2752&h=2752&spp=1024#{"fov":74,"pitch":3}
    index.html?auto=video#{"videoW":1290,"videoRes":2796,"fov":84,"pitch":11,"videoSpp":128}

| 裝置 | 解析度 | 參數 |
|---|---|---|
| 電腦 | 3840×2160 | 預設（fov 44） |
| iPad | 2752×2752 正方形，可裁成直向或橫向 | fov 74, pitch 3 |
| iPhone | 1290×2796 | fov 84, pitch 11 |

## 測試

    node tests/geodesic.test.mjs

測試項目：臨界撞擊參數 3√3、黑洞陰影角半徑、null 約束、收斂性、弱場偏折、紅移。

## 授權與致謝

- 宇航員模型：“Astronaut” by Poly by Google，CC-BY 3.0（經 Google model-viewer 範例資源取得）。
