# S.A.G.E Mumbai AWS Relay v2.0 (Vercel `bom1`)

Zero-Cloudflare-ASN India Relay (AWS Mumbai `ap-south-1`).

## Deploy (30 Seconds — Free Tier)
1. Upload these 3 files (`api/relay.js`, `vercel.json`, `package.json`) to a GitHub repo (or update your existing Mumbai Vercel Relay repo).
2. In **Vercel -> Project Settings -> Environment Variables**, set:
   - `RELAY_SECRET` = *(exact same value as `RELAY_SECRET` in MSM Study Cloudflare Pages)*
3. Redeploy on Vercel.
4. Open `https://<your-project>.vercel.app/health` -> should show `"ok": true, "region": "bom1", "secretConfigured": true`.
5. Open **MSM Study Admin Panel -> Diagnostics & Maintenance**:
   - Paste `https://<your-project>.vercel.app` into **Primary Relay Origin (StudyParcham)**
   - Paste `https://<your-project>.vercel.app` into **Own Private Media Proxy (Optional)**
   - Click **Save Domains & Ping** (takes effect in seconds — zero Cloudflare redeploy!).
