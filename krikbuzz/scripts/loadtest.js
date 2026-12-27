// Usage: node scripts/loadtest.js [clients] [url]. Reports ball delivery delay (server `at` to client).
const clients = Number(process.argv[2] || 1000);
const url = process.argv[3] || 'ws://127.0.0.1:3000';
const delays = [];
const sockets = [];
let open = 0;
for (let i = 0; i < clients; i++) {
  const ws = new WebSocket(`${url}/ws?matchId=demo`);
  ws.onopen = () => open++;
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.type === 'ball') delays.push(Date.now() - m.at);
  };
  sockets.push(ws);
  if (i % 200 === 199) await new Promise((r) => setTimeout(r, 100));
}
await new Promise((r) => setTimeout(r, 15000));
delays.sort((a, b) => a - b);
const pct = (p) => delays[Math.floor((delays.length - 1) * p)];
console.log(`${open}/${clients} connected, ${delays.length} deliveries; delay ms p50=${pct(0.5)} p99=${pct(0.99)} max=${pct(1)}`);
sockets.forEach((s) => s.close());
process.exit(0);
