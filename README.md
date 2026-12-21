# S.A.G.E Mumbai Relay (Vercel Edge · `bom1`)

Private, key-authenticated Mumbai (`bom1`) streaming proxy for **MSM Study** (`OWN_MEDIA_PROXY_BASES`) and **S.A.G.E Cloud** (`PROXY_BASE`).

## 1. Deploy on Vercel (2 Minutes, Zero Terminal)
1. Create a new **Private** GitHub repository (e.g. `sage-mumbai-relay`) and upload all files from this ZIP (`api/proxy.js`, `vercel.json`, `package.json`, `README.md`).
2. Go to [vercel.com/new](https://vercel.com/new) -> Import `sage-mumbai-relay`.
3. Under **Environment Variables**, add:
   - `RELAY_SECRET` = *(exact same value as your MSM Study `RELAY_SECRET` / S.A.G.E Cloud `MSM_RELAY_KEY`)*
4. Click **Deploy**.

## 2. Verify Health
Open `https://<your-app>.vercel.app/health` in your browser.
Expected JSON:
```json
{"ok":true,"service":"sage-mumbai-relay","region":"bom1","runtime":"edge","authConfigured":true}
```

## 3. Connect to MSM Study & S.A.G.E Cloud
- **MSM Study (Cloudflare Pages -> Settings -> Environment Variables):**
  - `OWN_MEDIA_PROXY_BASES` = `https://<your-app>.vercel.app`
  - *(or paste it in MSM Study Admin Panel -> Upstreams -> Own Media Proxy)*
- **S.A.G.E Cloud (GitHub Repo -> Settings -> Secrets -> Actions):**
  - `PROXY_BASE` = `https://<your-app>.vercel.app`
