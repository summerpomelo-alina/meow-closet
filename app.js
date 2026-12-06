/* =========================================================
   喵衣櫥 — 四隻貓陪你管理的電子衣櫥
   - 三個頁面：「我的衣櫥」（買了的）／「考慮中」（還沒下標的）／「喵的搭配」（從衣櫥挑出來的整套穿搭）
   - 上傳商品圖 → Claude 讀出名稱、尺寸、尺寸表、價格、賣家
   - 新增時比對衣櫥，有類似的會提醒「確定要下標嗎？」
   - 穿後心得（快速按鈕＋文字）、我的穿搭照、賣家穿搭照
   - 「評估」：用身形資料＋以前的穿著心得，給尺寸和穿搭建議
   資料存在 localStorage；照片存在 IndexedDB。
   ========================================================= */
'use strict';

/* ---------- 常數 ---------- */
const DEFAULT_CATS = ['衣服', '褲子', '裙子', '外套', '內搭', '鞋子', '配件'];
const DEFAULT_TAGS = ['剛好', '太長', '太短', '太寬鬆', '太緊', '袖子太長', '肩膀太寬', '布料太薄', '會透', '容易起毛球', '顏色跟照片不一樣', '很好搭', '常常穿'];
const GOOD_TAGS = new Set(['剛好', '很好搭', '常常穿', '舒服', '質感好']);
const BAD_TAGS = new Set(['太長', '太短', '太寬鬆', '太緊', '袖子太長', '肩膀太寬', '布料太薄', '會透', '容易起毛球', '顏色跟照片不一樣']);
const THEMES = [
  { id: 'c1', name: '茶茶', meta: '#E8DCCC' },  // 米白橘虎斑
  { id: 'c2', name: '發發', meta: '#E4DCD3' },  // 賓士
  { id: 'c3', name: '招招', meta: '#E2DDD6' },  // 藍眼重點色
  { id: 'c4', name: '木木', meta: '#DDD5C5' },  // 棕虎斑
];
const LIKE_LABELS = ['不太喜歡', '普通', '還不錯', '很喜歡', '超愛'];
const VERDICTS = { 可以下標: 'go', 再想想: 'wait', 不建議: 'no' };
const CURRENCY = { TWD: 'NT$', JPY: '¥', KRW: '₩', USD: 'US$', CNY: 'RMB ', HKD: 'HK$', EUR: '€' };
const ITEM_KEY = 'meowcloset.items.v1';
const SET_KEY = 'meowcloset.settings.v1';
const PROFILE_KEY = 'meowcloset.profile.v1';
const OUTFIT_KEY = 'meowcloset.outfits.v1';
const MAX_SHOTS = 5;

/* ---------- 小工具 ---------- */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const fmtDate = t => t ? new Date(t).toLocaleDateString('zh-TW', { year: 'numeric', month: 'long', day: 'numeric' }) : '';
const todayISO = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
const parsePrice = s => { const n = parseFloat(String(s ?? '').replace(/[,，\s]/g, '').replace(/[^\d.]/g, '')); return Number.isFinite(n) && n > 0 ? n : null; };
const fmtPrice = (n, cur = 'TWD') => n ? `${CURRENCY[cur] || (cur + ' ')}${Math.round(n).toLocaleString('en-US')}` : '';
const blobToDataURL = b => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(b); });
const blobToBase64 = async b => (await blobToDataURL(b)).split(',')[1];

/* ---------- 儲存 ---------- */
function loadJSON(key, fallback) {
  try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; } catch { return fallback; }
}
function saveJSON(key, val) {
  try { localStorage.setItem(key, JSON.stringify(val)); return true; }
  catch (e) { toast('儲存空間不足，請先匯出備份'); console.error(e); return false; }
}
let items = loadJSON(ITEM_KEY, []);
let profile = loadJSON(PROFILE_KEY, {});
// 喵的搭配：{ id, name, itemIds（照挑的順序）, note, createdAt, updatedAt }
let outfits = loadJSON(OUTFIT_KEY, []);
let settings = Object.assign(
  { apiKey: '', model: 'claude-opus-5-5', theme: 'c1', catNames: THEMES.map(t => t.name), cats: DEFAULT_CATS.slice(), tags: DEFAULT_TAGS.slice(), tab: 'owned' },
  loadJSON(SET_KEY, {}));
const saveItems = () => saveJSON(ITEM_KEY, items);
const saveSettings = () => saveJSON(SET_KEY, settings);
const saveProfile = () => saveJSON(PROFILE_KEY, profile);
const saveOutfits = () => saveJSON(OUTFIT_KEY, outfits);
const catName = id => settings.catNames[THEMES.findIndex(t => t.id === id)] || '';
const curCatName = () => catName(settings.theme);
const byId = id => items.find(x => x.id === id);
const owned = () => items.filter(x => x.status === 'owned');

/* ---------- 照片（IndexedDB）：每張存縮圖和大圖 ---------- */
const photoDB = (() => {
  let dbp = null;
  const open = () => dbp || (dbp = new Promise((res, rej) => {
    const r = indexedDB.open('meowcloset', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('photos', { keyPath: 'id' });
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  }));
  const run = async (mode, fn) => {
    const db = await open();
    return new Promise((res, rej) => {
      const t = db.transaction('photos', mode);
      const req = fn(t.objectStore('photos'));
      t.oncomplete = () => res(req && req.result);
      t.onerror = () => rej(t.error);
    });
  };
  return {
    put: rec => run('readwrite', s => s.put(rec)),
    get: id => run('readonly', s => s.get(id)),
    del: id => run('readwrite', s => s.delete(id)),
  };
})();
const urlCache = new Map();
async function photoURL(id, kind = 'thumb') {
  const key = id + ':' + kind;
  if (urlCache.has(key)) return urlCache.get(key);
  try {
    const rec = await photoDB.get(id);
    if (!rec) return null;
    const u = URL.createObjectURL(rec[kind] || rec.full);
    urlCache.set(key, u); return u;
  } catch { return null; }
}
function hydratePhotos(root = document) {
  $$('img[data-pid]', root).forEach(async img => {
    const u = await photoURL(img.dataset.pid, img.dataset.kind || 'thumb');
    if (u) img.src = u;
  });
}
async function deletePhotoRecords(ids = []) {
  for (const id of ids) {
    try { await photoDB.del(id); } catch {}
    for (const k of ['thumb', 'full']) { const u = urlCache.get(id + ':' + k); if (u) { URL.revokeObjectURL(u); urlCache.delete(id + ':' + k); } }
  }
}
const allPhotoIds = it => [...(it.productPhotos || []), ...(it.modelPhotos || []), ...(it.myPhotos || [])];
// 衣服的照片＋搭配的實穿照（備份、匯入時用）
const everyPhotoId = () => [...items.flatMap(allPhotoIds), ...outfits.flatMap(o => o.photos || [])];

/* ---------- 圖片處理 ---------- */
function loadImage(fileOrBlob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(fileOrBlob);
    const img = new Image();
    img.onload = () => { resolve(img); setTimeout(() => URL.revokeObjectURL(url), 1000); };
    img.onerror = () => reject(new Error('讀不到這張圖片'));
    img.src = url;
  });
}
function drawScaled(img, maxSide) {
  const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.round(img.naturalWidth * scale), h = Math.round(img.naturalHeight * scale);
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h); ctx.drawImage(img, 0, 0, w, h);
  return c;
}
const resizeBlob = (img, maxSide, q) => new Promise(r => drawScaled(img, maxSide).toBlob(r, 'image/jpeg', q));
// 存一張照片到 IndexedDB，回傳 id
async function storePhoto(fileOrImg) {
  const img = fileOrImg instanceof HTMLImageElement ? fileOrImg : await loadImage(fileOrImg);
  const [thumb, full] = await Promise.all([resizeBlob(img, 520, 0.82), resizeBlob(img, 1600, 0.86)]);
  const id = 'ph_' + uid();
  await photoDB.put({ id, thumb, full, createdAt: Date.now() });
  return id;
}

/* ---------- 狀態 ---------- */
let filter = { cat: '全部', q: '', sort: 'new' };
let draft = null;              // 編輯中的資料
let openDetailId = null;
let viewing = null;            // 照片檢視 {itemId, field, ids, index}
let evaluatingId = null;

/* =========================================================
   主題（四隻貓）
   ========================================================= */
function applyTheme(id, { announce = false } = {}) {
  if (!THEMES.some(t => t.id === id)) id = 'c1';
  settings.theme = id;
  document.documentElement.dataset.theme = id;
  $('meta[name="theme-color"]').setAttribute('content', THEMES.find(t => t.id === id).meta);
  renderCatSwitch();
  if (announce) toast(`今天由「${curCatName()}」陪你挑衣服`);
}
function renderCatSwitch() {
  $('#curCatName').textContent = curCatName();
  $('#catSwitch').innerHTML = THEMES.map((t, i) => `
    <button class="cs-btn" data-theme-btn="${t.id}" aria-pressed="${settings.theme === t.id}">
      <span class="avatar" style="--head:url('assets/cats/${t.id}-head.jpg')"></span>
      <span>${esc(settings.catNames[i] || t.name)}</span>
    </button>`).join('');
}

/* =========================================================
   類似衣服比對（本機，不花錢）
   同分類為前提，再看顏色、款式關鍵字、名稱字面相似度。
   ========================================================= */
const COLOR_GROUPS = [
  ['黑', /黑|black|炭/i], ['白', /白|象牙|white|ivory/i], ['米杏', /米|杏|奶油|燕麥|奶茶|卡其|駝|beige|cream|oat|khaki/i],
  ['棕', /咖啡|棕|摩卡|焦糖|可可|巧克力|栗|brown|mocha/i], ['灰', /灰|麻花|gr[ae]y/i], ['藍', /藍|丹寧|牛仔|水洗|navy|blue|denim/i],
  ['綠', /綠|橄欖|抹茶|軍|green|olive|khaki green/i], ['紅', /紅|磚|burgundy|red|wine/i], ['粉', /粉|玫瑰|藕|pink/i],
  ['紫', /紫|薰衣草|芋|purple|lilac|lavender/i], ['黃', /黃|芥末|奶黃|yellow|mustard/i], ['橘', /橘|orange/i],
];
const STYLE_WORDS = [
  ['針織', /針織|毛衣|knit/i], ['開襟', /開襟|cardigan/i], ['襯衫', /襯衫|shirt/i], ['T恤', /T恤|短T|長T|tee|\bT\b/i],
  ['帽T', /帽T|連帽|衛衣|hoodie|大學T/i], ['背心', /背心|無袖|vest/i], ['西裝', /西裝|blazer/i], ['風衣', /風衣|trench/i],
  ['大衣', /大衣|coat/i], ['羽絨', /羽絨|鋪棉|down/i], ['夾克', /夾克|jacket/i], ['牛仔', /牛仔|丹寧|denim|jean/i],
  ['寬褲', /寬褲|闊腿|wide/i], ['直筒', /直筒|straight/i], ['短褲', /短褲|shorts/i], ['長裙', /長裙|maxi/i],
  ['短裙', /短裙|mini/i], ['百褶', /百褶|pleat/i], ['條紋', /條紋|stripe/i], ['格紋', /格紋|格子|plaid|check/i],
  ['花紋', /碎花|印花|floral/i], ['高領', /高領|turtle/i], ['V領', /V領|v-?neck/i], ['圓領', /圓領/], ['短版', /短版|crop/i],
  ['長版', /長版/], ['長袖', /長袖/], ['短袖', /短袖/], ['球鞋', /球鞋|運動鞋|老爹|sneaker/i], ['樂福', /樂福|loafer/i],
  ['靴', /靴|boot/i], ['涼鞋', /涼鞋|拖鞋|sandal/i], ['瑪莉珍', /瑪莉珍|mary/i], ['燈芯絨', /燈芯絨|corduroy/i],
  ['雪紡', /雪紡|chiffon/i], ['亞麻', /亞麻|linen/i], ['皮革', /皮革|皮衣|leather/i], ['蕾絲', /蕾絲|lace/i], ['洋裝', /洋裝|連身/],
];
const normName = s => String(s || '').normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
const bigrams = s => { const n = normName(s); const out = new Set(); for (let i = 0; i < n.length - 1; i++) out.add(n.slice(i, i + 2)); return out; };
function features(it) {
  const colorText = `${it.color || ''} ${it.name || ''}`;
  const allText = `${it.name || ''} ${it.material || ''} ${it.note || ''}`;
  return {
    colors: new Set(COLOR_GROUPS.filter(([, re]) => re.test(colorText)).map(([k]) => k)),
    styles: new Set(STYLE_WORDS.filter(([, re]) => re.test(allText)).map(([k]) => k)),
    grams: bigrams(it.name),
  };
}
function similarity(a, b, fa = features(a), fb = features(b)) {
  if (!a.category || a.category !== b.category) return null;
  let score = 1, why = ['同樣是' + a.category];
  const colors = [...fa.colors].filter(c => fb.colors.has(c));
  if (colors.length) { score += 2; why.push(`都是${colors[0]}色系`); }
  const styles = [...fa.styles].filter(s => fb.styles.has(s));
  if (styles.length) { score += 1.5 * Math.min(3, styles.length); why.push('都是' + styles.slice(0, 3).join('、')); }
  const inter = [...fa.grams].filter(g => fb.grams.has(g)).length;
  const jac = inter / Math.max(1, fa.grams.size + fb.grams.size - inter);
  score += jac * 4;
  const same = normName(a.name) && normName(a.name) === normName(b.name) || (a.seller && a.seller === b.seller && jac > 0.6);
  if (a.seller && b.seller && normName(a.seller) === normName(b.seller)) score += 0.5;
  if (same) { score += 5; why = ['可能是同一件']; }
  return { score, why: why.join('、'), same };
}
// 衣櫥（已買）裡跟 it 類似的衣服
function findSimilar(it, { excludeId = it.id, limit = 5 } = {}) {
  if (!it.category || !(it.name || it.color)) return [];
  const fa = features(it);
  return owned()
    .filter(o => o.id !== excludeId)
    .map(o => ({ it: o, ...(similarity(it, o, fa) || { score: 0 }) }))
    .filter(r => r.score >= 3)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

/* =========================================================
   Claude：讀商品圖、評估要不要下標
   ========================================================= */
const allCats = () => {
  const s = new Set(settings.cats);
  items.forEach(it => it.category && s.add(it.category));
  return [...s];
};

const productSchema = () => ({
  type: 'object',
  properties: {
    is_clothing: { type: 'boolean' },
    name: { type: 'string' },
    category: { type: 'string', enum: allCats() },
    seller: { type: 'string' },
    price: { type: 'number' },
    currency: { type: 'string' },
    sizes: { type: 'array', items: { type: 'string' } },
    size_chart: { type: 'string' },
    color: { type: 'string' },
    material: { type: 'string' },
    model_info: { type: 'string' },
    features: { type: 'string' },
  },
  required: ['is_clothing', 'name', 'category', 'seller', 'price', 'currency', 'sizes', 'size_chart', 'color', 'material', 'model_info', 'features'],
  additionalProperties: false,
});
const PRODUCT_PROMPT = n => `這 ${n} 張圖是使用者在網路上看到的同一件衣服（或鞋子、配件）的商品資料：可能是賣場截圖、IG 貼文、尺寸表或模特兒穿搭照。使用者想把它記到電子衣櫥裡。請讀出：
- is_clothing：是不是衣服、鞋子或配件的商品
- name：簡短好懂的商品名稱，例如「奶油色短版針織開襟衫」；不要放「免運」「限時」「熱銷」這類行銷字
- category：從清單中選最接近的一個：${allCats().join('、')}
- seller：賣家、店名或品牌，看不出來留空字串
- price：售價數字（有特價就填特價），看不到填 0
- currency：幣別代碼，例如 TWD、JPY、KRW、USD；台灣賣場的「$」是 TWD；看不到價格留空字串
- sizes：可以選的尺寸，例如 ["S","M","L"] 或 ["23.5","24","24.5"]，看不到給空陣列
- size_chart：把尺寸表整理成精簡文字，一個尺寸一行，例如「S：衣長 60／胸寬 50／袖長 55」，單位 cm 可以省略。只寫圖上有的數字，不要猜；沒有就留空字串
- color：顏色（中文）。有好幾個顏色可選就用「／」隔開，例如「奶油白／灰／黑」
- material：材質成分，沒有就留空字串
- model_info：模特兒的身高、體重、穿的尺寸，例如「模特兒 163cm 45kg 穿 M」，沒有就留空字串
- features：一句話說版型特色（寬鬆、短版、落肩、有彈性…），沒有就留空字串
如果圖片跟衣服、鞋子、配件無關，is_clothing 設為 false，其他欄位留空。`;

async function readProductImages(images) {
  const content = [];
  images.forEach((im, i) => {
    content.push({ type: 'text', text: `圖 ${i + 1}` });
    content.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: im } });
  });
  content.push({ type: 'text', text: PRODUCT_PROMPT(images.length) });
  const data = await claudeRequest({
    model: settings.model || 'claude-opus-5-5',
    max_tokens: 16000,
    output_config: { effort: 'low', format: { type: 'json_schema', schema: productSchema() } },
    messages: [{ role: 'user', content }],
  });
  return JSON.parse(responseText(data));
}

function responseText(data) {
  if (data.stop_reason === 'refusal') throw new Error('這次無法處理，請換張圖或手動輸入');
  const text = (data.content || []).filter(b => b.type === 'text').map(b => b.text).join('');
  if (!text) throw new Error(data.stop_reason === 'max_tokens' ? '回覆太長被截斷了，再試一次' : '沒有收到結果');
  return text;
}

/* ---------- 評估 ---------- */
const EVAL_SCHEMA = {
  type: 'object',
  properties: {
    verdict: { type: 'string', enum: Object.keys(VERDICTS) },
    score: { type: 'integer' },
    summary: { type: 'string' },
    similar: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, reason: { type: 'string' } }, required: ['id', 'reason'], additionalProperties: false } },
    size_advice: { type: 'string' },
    styling: { type: 'array', items: { type: 'object', properties: { idea: { type: 'string' }, with_ids: { type: 'array', items: { type: 'string' } } }, required: ['idea', 'with_ids'], additionalProperties: false } },
    concerns: { type: 'array', items: { type: 'string' } },
  },
  required: ['verdict', 'score', 'summary', 'similar', 'size_advice', 'styling', 'concerns'],
  additionalProperties: false,
};
const PROFILE_FIELDS = [['height', '身高', 'cm'], ['weight', '體重', 'kg'], ['shoulder', '肩寬', 'cm'], ['bust', '胸圍', 'cm'], ['waist', '腰圍', 'cm'], ['hip', '臀圍', 'cm'],
  ['topSize', '平常上衣尺寸', ''], ['bottomSize', '平常褲子尺寸', ''], ['shoeSize', '平常鞋子尺寸', '']];
const profileText = () => {
  const lines = PROFILE_FIELDS.filter(([k]) => profile[k]).map(([k, label, unit]) => `${label}：${profile[k]}${unit ? ' ' + unit : ''}`);
  if (profile.note) lines.push(`身形和喜好：${profile.note}`);
  return lines.length ? lines.join('\n') : '（使用者還沒填身形資料）';
};
const hasProfile = () => PROFILE_FIELDS.some(([k]) => profile[k]) || !!profile.note;
const cut = (s, n) => { s = String(s || '').replace(/\s*\n\s*/g, '；'); return s.length > n ? s.slice(0, n) + '…' : s; };
function itemLine(it, { detail = true } = {}) {
  const parts = [`[${it.id}]`, it.category || '未分類', it.name];
  if (it.color) parts.push('顏色 ' + it.color);
  if (it.seller) parts.push('賣家 ' + it.seller);
  if (detail) {
    if (it.size) parts.push((it.status === 'owned' ? '買的尺寸 ' : '考慮的尺寸 ') + it.size);
    if (it.sizeChart) parts.push('尺寸表 ' + cut(it.sizeChart, 160));
    if (it.material) parts.push('材質 ' + cut(it.material, 40));
    const r = it.review || {};
    if (r.tags?.length) parts.push('穿後心得 ' + r.tags.join('、'));
    if (r.text) parts.push(`心得「${cut(r.text, 120)}」`);
    if (r.like) parts.push(`喜歡程度 ${r.like}/5`);
  }
  return parts.join('｜');
}
const EVAL_PROMPT = (it, wardrobe) => `你是使用者的穿搭顧問，也是電子衣櫥的管家。使用者正在考慮要不要下標下面這件，請幫忙評估。回答用繁體中文，語氣像懂穿搭的好朋友，簡潔具體。

## 考慮中的這件
${itemLine(it)}
${it.price ? `價格：${fmtPrice(it.price, it.currency)}\n` : ''}${it.note ? `備註：${cut(it.note, 300)}\n` : ''}（附圖：這件的商品圖和賣家穿搭照）

## 使用者的身形
${profileText()}

## 衣櫥裡已經買的衣服（含穿過的心得）
${wardrobe || '（衣櫥還是空的）'}
（如果有附衣櫥裡衣服的照片，會標明是哪個 id）

## 請回答
- similar：衣櫥裡跟這件外觀或用途很像、買了可能會重複的衣服（同類型、相近顏色、相近版型）。只列真的很像的，沒有就給空陣列。id 一定要是上面清單裡的 id。reason 用一句話說哪裡像。
- size_advice：根據身形、尺寸表、模特兒資訊、以前的穿後心得（例如以前買的衣長 65 被標「太長」），建議選哪個尺寸、哪個部位要注意。資料不夠就直接說還需要看哪個數字。
- styling：2–3 個穿搭建議，盡量用衣櫥裡已經有的衣服來搭（with_ids 填用到的 id）；衣櫥裡沒有適合的，with_ids 給空陣列並說要搭什麼樣的單品。
- concerns：要注意的地方（重複、尺寸風險、材質、以前類似的衣服心得不好…），最多 4 點，沒有就給空陣列。
- verdict：「可以下標」「再想想」「不建議」三選一。
- score：推薦程度 1–5 的整數。
- summary：兩三句話的總結。`;

async function evaluateItem(it) {
  const wardrobeItems = owned().filter(o => o.id !== it.id)
    .sort((a, b) => (b.boughtTs || b.createdAt) - (a.boughtTs || a.createdAt)).slice(0, 150);
  const wardrobe = wardrobeItems.map(o => itemLine(o)).join('\n');
  const content = [];
  // 這件的照片：商品圖最多 3 張、賣家穿搭照最多 2 張
  const own = [...(it.productPhotos || []).slice(0, 3), ...(it.modelPhotos || []).slice(0, 2)];
  for (const id of own) {
    const rec = await photoDB.get(id).catch(() => null);
    if (rec) content.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: await blobToBase64(rec.full) } });
  }
  // 衣櫥裡最像的幾件附縮圖，讓 Claude 用看的比較
  const sims = findSimilar(it, { limit: 6 });
  for (const s of sims) {
    const pid = coverId(s.it);
    const rec = pid && await photoDB.get(pid).catch(() => null);
    if (!rec) continue;
    content.push({ type: 'text', text: `衣櫥裡的 [${s.it.id}] ${s.it.name}：` });
    content.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: await blobToBase64(rec.thumb) } });
  }
  content.push({ type: 'text', text: EVAL_PROMPT(it, wardrobe) });
  const data = await claudeRequest({
    model: settings.model || 'claude-opus-5-5',
    max_tokens: 16000,
    output_config: { effort: 'medium', format: { type: 'json_schema', schema: EVAL_SCHEMA } },
    messages: [{ role: 'user', content }],
  });
  const j = JSON.parse(responseText(data));
  const valid = id => byId(id)?.status === 'owned';
  const str = v => String(v || '').trim();
  return {
    verdict: VERDICTS[j.verdict] ? j.verdict : '再想想',
    score: Math.max(1, Math.min(5, Math.round(+j.score || 3))),
    summary: str(j.summary).slice(0, 500),
    similar: (j.similar || []).filter(s => valid(s.id)).slice(0, 6).map(s => ({ id: s.id, reason: str(s.reason).slice(0, 120) })),
    sizeAdvice: str(j.size_advice).slice(0, 600),
    styling: (j.styling || []).slice(0, 3).map(s => ({ idea: str(s.idea).slice(0, 300), withIds: (s.with_ids || []).filter(valid).slice(0, 4) })),
    concerns: (j.concerns || []).map(str).filter(Boolean).slice(0, 4).map(s => s.slice(0, 200)),
    at: Date.now(),
    model: settings.model,
  };
}

// 呼叫 Claude Messages API（瀏覽器直接呼叫）。開啟 server-side fallback：主模型婉拒時自動改用其他模型回答
async function claudeRequest(body) {
  if (!settings.apiKey) { const e = new Error('還沒設定 Claude API Key'); e.noKey = true; throw e; }
  const useFallback = body.model !== 'claude-haiku-5-5';
  const headers = {
    'content-type': 'application/json',
    'x-api-key': settings.apiKey,
    'anthropic-version': '2023-06-01',
    'anthropic-dangerous-direct-browser-access': 'true',
  };
  if (useFallback) { body.fallbacks = 'default'; headers['anthropic-beta'] = 'server-side-fallback-2026-07-01'; }
  const send = () => fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers, body: JSON.stringify(body) });

  let res = await send();
  if (res.status === 400 && useFallback && /fallback/i.test(await res.clone().text())) {
    // 帳號不支援 fallbacks beta：拿掉再試一次
    delete body.fallbacks; delete headers['anthropic-beta'];
    res = await send();
  }
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try { const j = await res.json(); msg = j.error?.message || msg; } catch {}
    if (res.status === 401) msg = 'API Key 不正確，請到設定檢查';
    if (res.status === 429) msg = '請求太頻繁，稍等一下再試';
    if (res.status === 529 || res.status >= 500) msg = 'Claude 暫時忙碌中，稍後再試';
    const err = new Error(msg); err.status = res.status;
    throw err;
  }
  return res.json();
}

/* =========================================================
   清單
   ========================================================= */
const coverId = it => (it.productPhotos || [])[0] || (it.modelPhotos || [])[0] || (it.myPhotos || [])[0] || null;
const thumbHTML = it => {
  const id = coverId(it);
  return id ? `<img data-pid="${id}" alt=""${posStyle(it, id)}>` : clothArt(it.category);
};
const sortTs = it => it.status === 'owned' ? (it.boughtTs || it.createdAt) : it.createdAt;
const searchText = it => [it.name, it.seller, it.color, it.category, it.material, it.note, it.size, ...(it.review?.tags || []), it.review?.text].join(' ').toLowerCase();

function tabItems() { return items.filter(it => it.status === settings.tab); }
function visibleItems() {
  const q = filter.q.trim().toLowerCase();
  let arr = tabItems();
  if (filter.cat !== '全部') arr = arr.filter(it => (it.category || '未分類') === filter.cat);
  if (q) arr = arr.filter(it => q.split(/\s+/).every(w => searchText(it).includes(w)));
  const order = allCats();
  const cmp = {
    new: (a, b) => sortTs(b) - sortTs(a),
    priceDesc: (a, b) => (b.price || 0) - (a.price || 0),
    priceAsc: (a, b) => (a.price || Infinity) - (b.price || Infinity),
    cat: (a, b) => order.indexOf(a.category) - order.indexOf(b.category) || sortTs(b) - sortTs(a),
  }[filter.sort] || (() => 0);
  return arr.sort(cmp);
}

function renderTabs() {
  $('#nOwned').textContent = items.filter(i => i.status === 'owned').length;
  $('#nWish').textContent = items.filter(i => i.status === 'wish').length;
  $('#nOutfits').textContent = outfits.length;
  $$('.tab').forEach(b => { const on = b.dataset.tab === settings.tab; b.classList.toggle('active', on); b.setAttribute('aria-selected', on); });
}

function sumPrices(arr) {
  // 只加總台幣，外幣另外標
  let twd = 0, other = 0;
  arr.forEach(it => { if (!it.price) return; if ((it.currency || 'TWD') === 'TWD') twd += it.price; else other++; });
  return fmtPrice(twd) + (other ? `＋${other} 件外幣` : '');
}
function renderSummary() {
  const el = $('#summary');
  if (settings.tab === 'outfits') {
    const used = new Set(outfits.flatMap(o => o.itemIds).filter(byId));
    el.innerHTML = outfits.length ? `<span>搭配 <b>${outfits.length}</b> 組</span><span>用到 <b>${used.size}</b> 件衣服</span>` : '';
    return;
  }
  const arr = tabItems();
  if (!arr.length) { el.innerHTML = ''; return; }
  if (settings.tab === 'owned') {
    const now = new Date();
    const month = arr.filter(it => { const d = new Date(sortTs(it)); return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth(); }).length;
    const reviewed = arr.filter(it => it.review?.tags?.length || it.review?.text).length;
    el.innerHTML = `<span>衣櫥裡有 <b>${arr.length}</b> 件</span>` +
      (sumPrices(arr) ? `<span>共花了 <b>${sumPrices(arr)}</b></span>` : '') +
      `<span>這個月買了 <b>${month}</b> 件</span><span>寫了心得 <b>${reviewed}</b> 件</span>`;
  } else {
    const evald = arr.filter(it => it.evaluation).length;
    const dup = arr.filter(it => findSimilar(it, { limit: 1 }).length).length;
    el.innerHTML = `<span>考慮中 <b>${arr.length}</b> 件</span>` +
      (sumPrices(arr) ? `<span>全買要 <b>${sumPrices(arr)}</b></span>` : '') +
      `<span>評估過 <b>${evald}</b> 件</span>` + (dup ? `<span>衣櫥有類似的 <b>${dup}</b> 件</span>` : '');
  }
}
function renderNudge() {
  const el = $('#profileNudge');
  const show = settings.tab === 'wish' && !hasProfile();
  el.classList.toggle('hidden', !show);
  if (show) el.innerHTML = `<div class="avatar" aria-hidden="true"></div><span>先填身高、體重、三圍，評估尺寸會更準。</span><button class="chip-btn" data-open-profile>去填寫</button>`;
}
function renderCatFilter() {
  const arr = tabItems();
  const counts = {};
  arr.forEach(it => { const c = it.category || '未分類'; counts[c] = (counts[c] || 0) + 1; });
  const cats = [...allCats(), '未分類'].filter(c => counts[c]);
  if (filter.cat !== '全部' && !counts[filter.cat]) filter.cat = '全部';
  $('#catFilter').innerHTML = [['全部', arr.length], ...cats.map(c => [c, counts[c]])].map(([c, n]) =>
    `<button class="chip ${filter.cat === c ? 'active' : ''}" data-cat="${esc(c)}">${esc(c)}<span class="n">${n}</span></button>`).join('');
}
const tagClass = t => GOOD_TAGS.has(t) ? 'good' : BAD_TAGS.has(t) ? 'bad' : '';
function cardHTML(it) {
  let badges = '';
  if (it.status === 'wish') {
    if (it.evaluation) badges += `<span class="item-badge ${VERDICTS[it.evaluation.verdict]}">${esc(it.evaluation.verdict)}</span>`;
    const n = findSimilar(it).length;
    if (n) badges += `<span class="item-badge dup">衣櫥有 ${n} 件類似</span>`;
  }
  const tags = it.status === 'owned' ? (it.review?.tags || []).slice(0, 2).map(t => `<span class="tag ${tagClass(t)}">${esc(t)}</span>`).join('') : '';
  const sub = [it.seller, it.size && (it.status === 'owned' ? '買 ' : '考慮 ') + it.size].filter(Boolean).join('・');
  return `
    <button class="item" data-open="${it.id}">
      <div class="item-ph">${thumbHTML(it)}${badges}</div>
      <div class="item-main">
        <div class="item-name">${esc(it.name)}</div>
        ${sub ? `<div class="item-sub">${esc(sub)}</div>` : ''}
        <div class="item-meta">${it.price ? `<span class="price">${fmtPrice(it.price, it.currency)}</span>` : ''}<span class="tag outline">${esc(it.category || '未分類')}</span>${tags}</div>
      </div>
    </button>`;
}
function renderGrid() {
  if (settings.tab === 'outfits') return renderOutfits();
  const arr = visibleItems();
  const grid = $('#grid');
  grid.innerHTML = arr.map(cardHTML).join('');
  hydratePhotos(grid);
  const empty = !arr.length;
  $('#empty').classList.toggle('hidden', !empty);
  if (empty) {
    const hasAny = tabItems().length;
    $('#emptyCap').textContent = hasAny ? '找不到符合的' : settings.tab === 'owned' ? '衣櫥還是空的' : '還沒有考慮中的衣服';
    $('#emptyText').textContent = hasAny ? '換個關鍵字或分類試試看。'
      : settings.tab === 'owned' ? '買了的衣服，按右下角「新增」上傳商品圖就收進來。'
      : '看到喜歡但還沒下標的，先存在這裡，下標前按「評估」問問貓咪。';
  }
}
function renderAll() {
  const isOutfits = settings.tab === 'outfits';
  // 搭配頁不用搜尋、排序、分類，清單換成一組一組的搭配
  $('#filters').classList.toggle('hidden', isOutfits);
  $('#catFilter').classList.toggle('hidden', isOutfits);
  $('#grid').classList.toggle('hidden', isOutfits);
  $('#outfitList').classList.toggle('hidden', !isOutfits);
  $('#btnAdd').setAttribute('aria-label', isOutfits ? '新增搭配' : '新增衣服');
  renderTabs(); renderSummary(); renderNudge();
  if (!isOutfits) renderCatFilter();
  renderGrid();
}

/* =========================================================
   喵的搭配
   ========================================================= */
const ZH_DIGITS = '零一二三四五六七八九';
function zhNum(n) {
  if (n <= 0 || n >= 100) return String(n);
  if (n < 10) return ZH_DIGITS[n];
  const t = Math.floor(n / 10), o = n % 10;
  return (t > 1 ? ZH_DIGITS[t] : '') + '十' + (o ? ZH_DIGITS[o] : '');
}
// 第一次搭配、第二次搭配…（名字重複就往下數）
function nextOutfitName() {
  const nameOf = n => `第${zhNum(n)}次搭配`;
  let n = outfits.length + 1;
  while (outfits.some(o => o.name === nameOf(n))) n++;
  return nameOf(n);
}
const outfitItems = o => (o.itemIds || []).map(byId).filter(Boolean);
const outfitsWith = id => outfits.filter(o => (o.itemIds || []).includes(id));

function renderOutfits() {
  const box = $('#outfitList');
  // 新的搭配在最上面
  const list = [...outfits].sort((a, b) => b.createdAt - a.createdAt);
  const tip = list.some(o => outfitItems(o).length > 1) ? `<p class="outfit-tip muted small">長按卡片，可以拖曳換位置</p>` : '';
  box.innerHTML = tip + list.map(o => {
    const its = outfitItems(o);
    return `<article class="outfit" id="outfit-${o.id}">
      <div class="outfit-head">
        <div><h3>${esc(o.name)}</h3><small class="muted">${fmtDate(o.createdAt)}・${its.length} 件</small></div>
        <button class="chip-btn" data-edit-outfit="${o.id}">編輯</button>
      </div>
      ${outfitPhotoBtnHTML(o)}
      ${o.note ? `<p class="outfit-note">${esc(o.note)}</p>` : ''}
      ${its.length ? `<div class="grid">${its.map(cardHTML).join('')}</div>`
        : `<p class="muted small">這套的衣服都被刪掉了，按「編輯」重新挑。</p>`}
    </article>`;
  }).join('');
  hydratePhotos(box);
  const empty = !outfits.length;
  $('#empty').classList.toggle('hidden', !empty);
  if (empty) {
    $('#emptyCap').textContent = '還沒有搭配';
    $('#emptyText').textContent = owned().length
      ? '試穿覺得好看的組合，按右下角「新增」從衣櫥挑出來存成一套，下次出門直接穿。'
      : '先把買了的衣服收進「我的衣櫥」，就能在這裡挑搭配。';
  }
}
// 實穿照按鈕：有照片就顯示第一張和張數，沒有就寫「還沒有」，點了直接上傳
function outfitPhotoBtnHTML(o) {
  const ph = o.photos || [];
  if (!ph.length) return `<button class="outfit-photo-btn none" data-outfit-photos="${o.id}">
      <span class="op-icon" aria-hidden="true">📷</span><span><b>實穿照：還沒有</b><small>穿上身拍一張，點這裡上傳</small></span></button>`;
  return `<button class="outfit-photo-btn" data-outfit-photos="${o.id}">
      <span class="op-thumb"><img data-pid="${ph[0]}" alt=""></span>
      <span><b>看實穿照</b><small>${ph.length} 張・點開看實際穿起來的樣子</small></span><span class="op-go" aria-hidden="true">›</span></button>`;
}
function pickOutfitPhotos(oid) {
  const inp = $('#outfitPhotoInput');
  inp.dataset.outfit = oid;
  inp.click();
}
async function addOutfitPhotos(oid, files) {
  const o = outfits.find(x => x.id === oid);
  if (!o || !files.length) return;
  const added = [];
  for (const file of files) {
    try { added.push(await storePhoto(file)); }
    catch (e) { toast(e.message); }
  }
  if (!added.length) return;
  o.photos = [...(o.photos || []), ...added];
  o.updatedAt = Date.now();
  saveOutfits(); renderAll();
  openOutfitViewer(o, o.photos.length - added.length);
  toast(`加了 ${added.length} 張實穿照`);
}
function scrollToOutfit(id) {
  requestAnimationFrame(() => document.getElementById('outfit-' + id)?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
}
function showOutfit(id) {
  closeSheets();
  if (settings.tab !== 'outfits') { settings.tab = 'outfits'; saveSettings(); }
  renderAll();
  scrollToOutfit(id);
}

/* ---------- 新增 / 編輯搭配 ---------- */
let odraft = null; // { id, isNew, itemIds, cat }
function openOutfitEdit(o = null, { itemIds = [] } = {}) {
  if (!o && !owned().length) { toast('衣櫥還是空的，先把買了的衣服收進衣櫥'); return; }
  odraft = { id: o?.id || uid(), isNew: !o, itemIds: [...(o?.itemIds || itemIds)], cat: '全部' };
  const f = $('#outfitForm');
  f.reset();
  f.elements.name.value = o?.name || nextOutfitName();
  f.elements.note.value = o?.note || '';
  $('#outfitTitle').textContent = o ? '編輯搭配' : '新增搭配';
  $('#btnRemoveOutfit').classList.toggle('hidden', !o);
  renderOutfitPicker();
  openSheet('sheetOutfit');
  $('#sheetOutfit .sheet-body').scrollTop = 0;
}
function renderOutfitPicker() {
  if (!odraft) return;
  const sel = odraft.itemIds = odraft.itemIds.filter(byId);
  $('#ofCount').textContent = sel.length;
  $('#ofSelected').innerHTML = sel.length
    ? sel.map(id => { const it = byId(id); return `<button type="button" class="of-sel" data-unpick="${id}" aria-label="拿掉${esc(it.name)}"><span class="sim-ph">${thumbHTML(it)}</span><i aria-hidden="true">×</i></button>`; }).join('')
    : `<p class="muted small">還沒挑，從下面點衣服加進來。</p>`;
  // 可以挑的：衣櫥裡的衣服（已經在這套裡、但後來改回考慮中的也列出來）
  const pool = items.filter(it => it.status === 'owned' || sel.includes(it.id));
  const counts = {};
  pool.forEach(it => { const c = it.category || '未分類'; counts[c] = (counts[c] || 0) + 1; });
  const cats = [...allCats(), '未分類'].filter(c => counts[c]);
  if (odraft.cat !== '全部' && !counts[odraft.cat]) odraft.cat = '全部';
  $('#ofCats').innerHTML = [['全部', pool.length], ...cats.map(c => [c, counts[c]])].map(([c, n]) =>
    `<button type="button" class="chip ${odraft.cat === c ? 'active' : ''}" data-of-cat="${esc(c)}">${esc(c)}<span class="n">${n}</span></button>`).join('');
  const order = allCats();
  const rank = it => { const i = order.indexOf(it.category); return i < 0 ? 99 : i; };
  const shown = pool.filter(it => odraft.cat === '全部' || (it.category || '未分類') === odraft.cat)
    .sort((a, b) => rank(a) - rank(b) || sortTs(b) - sortTs(a));
  $('#ofPick').innerHTML = shown.map(it => {
    const n = sel.indexOf(it.id) + 1;
    return `<button type="button" class="of-item ${n ? 'on' : ''}" data-pick-item="${it.id}" aria-pressed="${n > 0}">
      <span class="of-ph">${thumbHTML(it)}${n ? `<b class="of-n">${n}</b>` : ''}</span>
      <span class="of-name">${esc(it.name)}</span>
    </button>`;
  }).join('');
  hydratePhotos($('#sheetOutfit'));
}
function toggleOutfitItem(id) {
  if (!odraft) return;
  const i = odraft.itemIds.indexOf(id);
  if (i >= 0) odraft.itemIds.splice(i, 1); else odraft.itemIds.push(id);
  renderOutfitPicker();
}
function saveOutfit(e) {
  e.preventDefault();
  if (!odraft) return;
  const f = $('#outfitForm').elements;
  const ids = odraft.itemIds.filter(byId);
  if (!ids.length) { toast('至少挑一件衣服'); return; }
  const name = f.name.value.trim() || nextOutfitName();
  let o = outfits.find(x => x.id === odraft.id);
  if (!o) { o = { id: odraft.id, createdAt: Date.now() }; outfits.push(o); }
  Object.assign(o, { name, itemIds: ids, note: f.note.value.trim(), updatedAt: Date.now() });
  if (!saveOutfits()) return;
  const isNew = odraft.isNew;
  showOutfit(o.id);
  toast(isNew ? `「${name}」存好了` : '已儲存');
}
function removeOutfit() {
  const o = odraft && outfits.find(x => x.id === odraft.id);
  const nPh = (o?.photos || []).length;
  if (!o || !confirm(`確定要刪除「${o.name}」？${nPh ? `這套的 ${nPh} 張實穿照也會一起刪掉，` : ''}衣服本身不會被刪掉。`)) return;
  if (nPh) deletePhotoRecords(o.photos);
  outfits = outfits.filter(x => x.id !== o.id);
  saveOutfits();
  closeSheets(); renderAll();
  toast('已刪除這套搭配');
}

/* ---------- 搭配裡的卡片：長按拖曳換位置（滑鼠直接拖） ---------- */
function bindOutfitDrag() {
  const list = $('#outfitList');
  let st = null;            // 這次按下去的狀態
  let suppressClick = false; // 拖完放開時不要順便打開衣服

  const startDrag = () => {
    const r = st.card.getBoundingClientRect();
    st.dragging = true;
    st.dx = st.x0 - r.left; st.dy = st.y0 - r.top;
    st.lastX = st.x0; st.lastY = st.y0;
    const g = st.card.cloneNode(true);
    g.classList.add('drag-ghost');
    g.removeAttribute('data-open');
    Object.assign(g.style, { width: r.width + 'px', height: r.height + 'px', left: r.left + 'px', top: r.top + 'px' });
    document.body.appendChild(g);
    st.ghost = g;
    st.card.classList.add('drag-src');
    try { navigator.vibrate?.(12); } catch {}
    tick();
  };
  const moveTo = (x, y) => {
    st.lastX = x; st.lastY = y;
    st.ghost.style.left = (x - st.dx) + 'px';
    st.ghost.style.top = (y - st.dy) + 'px';
    const el = document.elementFromPoint(x, y)?.closest('.item');
    if (!el || el === st.card || el.parentElement !== st.grid) return;
    const cards = [...st.grid.children];
    const from = cards.indexOf(st.card), to = cards.indexOf(el);
    st.grid.insertBefore(st.card, from < to ? el.nextSibling : el);
  };
  // 拖到畫面上緣、下緣時自動捲動
  const tick = () => {
    if (!st?.dragging) return;
    const y = st.lastY, top = 110, bottom = innerHeight - 90;
    const v = y < top ? -Math.ceil((top - y) / 5) : y > bottom ? Math.ceil((y - bottom) / 5) : 0;
    if (v) { window.scrollBy(0, v); moveTo(st.lastX, y); }
    st.raf = requestAnimationFrame(tick);
  };
  const finish = () => {
    if (!st) return;
    clearTimeout(st.timer);
    cancelAnimationFrame(st.raf);
    if (st.dragging) {
      st.ghost.remove();
      st.card.classList.remove('drag-src');
      suppressClick = true; setTimeout(() => { suppressClick = false; }, 400);
      const o = outfits.find(x => x.id === st.oid);
      const order = [...st.grid.querySelectorAll('.item[data-open]')].map(c => c.dataset.open);
      if (o && order.join() !== outfitItems(o).map(i => i.id).join()) {
        o.itemIds = order; o.updatedAt = Date.now();
        saveOutfits();
        toast('順序已更新');
      }
    }
    st = null;
  };

  list.addEventListener('pointerdown', e => {
    if (e.button > 0 || st) return;
    const card = e.target.closest('.outfit .grid .item');
    if (!card || card.parentElement.children.length < 2) return;
    st = { card, grid: card.parentElement, oid: card.closest('.outfit').id.replace('outfit-', ''), pid: e.pointerId,
      x0: e.clientX, y0: e.clientY, mouse: e.pointerType === 'mouse', dragging: false };
    // 手指要長按才開始拖，這樣一般滑動還是在捲畫面
    if (!st.mouse) st.timer = setTimeout(() => { if (st && !st.dragging) startDrag(); }, 380);
  });
  document.addEventListener('pointermove', e => {
    if (!st || e.pointerId !== st.pid) return;
    if (!st.dragging) {
      const d = Math.hypot(e.clientX - st.x0, e.clientY - st.y0);
      if (st.mouse && d > 6) startDrag();
      else { if (!st.mouse && d > 10) { clearTimeout(st.timer); st = null; } return; }
    }
    e.preventDefault();
    moveTo(e.clientX, e.clientY);
  }, { passive: false });
  document.addEventListener('pointerup', e => { if (st && e.pointerId === st.pid) finish(); });
  document.addEventListener('pointercancel', e => { if (st && e.pointerId === st.pid) finish(); });
  // 拖曳中不讓畫面跟著捲
  document.addEventListener('touchmove', e => { if (st?.dragging && e.cancelable) e.preventDefault(); }, { passive: false });
  list.addEventListener('click', e => { if (suppressClick) { e.preventDefault(); e.stopPropagation(); } }, true);
  list.addEventListener('contextmenu', e => { if (e.target.closest('.outfit .grid .item')) e.preventDefault(); });
  list.addEventListener('dragstart', e => e.preventDefault());
}

/* =========================================================
   抽屜 / 覆蓋層
   ========================================================= */
function openSheet(id) {
  $$('.sheet').forEach(s => s.classList.add('hidden'));
  $('#backdrop').classList.remove('hidden');
  $('#' + id).classList.remove('hidden');
  document.body.style.overflow = 'hidden';
}
function closeSheets() {
  if (draft && !draft.saved) discardDraft();
  draft = null; odraft = null;
  $$('.sheet').forEach(s => { s.classList.add('hidden'); s.classList.remove('dragging', 'settling'); s.style.transform = ''; });
  $('#backdrop').classList.add('hidden');
  $('#backdrop').style.opacity = '';
  document.body.style.overflow = '';
  openDetailId = null;
}
/* 下滑關閉抽屜：從把手／標題往下拖一定能關；內容捲到最上面時從內容往下拖也能關。新增表單只接受從把手拖。 */
function dismissSheet(sheet) {
  sheet.classList.remove('dragging');
  sheet.classList.add('settling');
  sheet.style.transform = 'translateY(100%)';
  $('#backdrop').style.opacity = '0';
  setTimeout(closeSheets, 220);
}
function enableSwipeToClose(sheet, { fromBody = true } = {}) {
  const body = $('.sheet-body', sheet);
  const backdrop = $('#backdrop');
  let x0 = 0, y0 = 0, t0 = 0, dy = 0, state = null;
  sheet.addEventListener('touchstart', e => {
    state = null;
    if (e.touches.length !== 1) return;
    const inBody = body.contains(e.target);
    if (inBody && (!fromBody || body.scrollTop > 0 || e.target.closest('textarea, input'))) return;
    x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; t0 = e.timeStamp; dy = 0; state = 'maybe';
  }, { passive: true });
  sheet.addEventListener('touchmove', e => {
    if (!state) return;
    dy = e.touches[0].clientY - y0;
    if (state === 'maybe') {
      const dx = e.touches[0].clientX - x0;
      if (Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(dy)) { state = null; return; }
      if (dy > 8) { state = 'drag'; sheet.classList.add('dragging'); }
      else if (dy < -8) { state = null; return; }
      else return;
    }
    if (e.cancelable) e.preventDefault();
    const d = Math.max(0, dy);
    sheet.style.transform = `translateY(${d}px)`;
    backdrop.style.opacity = String(Math.max(0.15, 1 - d / Math.max(1, sheet.offsetHeight)));
  }, { passive: false });
  const end = e => {
    if (state !== 'drag') { state = null; return; }
    state = null;
    const speed = dy / Math.max(1, e.timeStamp - t0);
    if (dy > Math.min(140, sheet.offsetHeight * 0.25) || (dy > 40 && speed > 0.5)) return dismissSheet(sheet);
    sheet.classList.remove('dragging');
    sheet.classList.add('settling');
    sheet.style.transform = ''; backdrop.style.opacity = '';
    setTimeout(() => sheet.classList.remove('settling'), 240);
  };
  sheet.addEventListener('touchend', end);
  sheet.addEventListener('touchcancel', end);
}
const closeOverlays = () => { $$('.overlay').forEach(o => o.classList.add('hidden')); viewing = null; pe = null; };

/* 貓掌評分（掌的圖案跟著主題貓） */
function mountPaws(el, value, labels, onChange) {
  const draw = v => {
    el.innerHTML = [1, 2, 3, 4, 5].map(i =>
      `<button type="button" class="paw ${i <= v ? 'on' : ''}" data-v="${i}" aria-label="${i} 分"></button>`).join('') +
      `<span class="paw-label">${v ? labels[v - 1] : '喜歡程度'}</span>`;
  };
  draw(value || 0);
  el.onclick = e => {
    const b = e.target.closest('.paw'); if (!b) return;
    let v = +b.dataset.v;
    if (v === value) v = 0;
    value = v; draw(v); onChange(v);
  };
}
const miniPaws = n => `<span class="mini-paws" aria-label="${n} 分">${[1, 2, 3, 4, 5].map(i => `<i class="${i <= n ? '' : 'off'}"></i>`).join('')}</span>`;

/* =========================================================
   新增 / 編輯
   ========================================================= */
const FORM_FIELDS = ['name', 'seller', 'price', 'currency', 'size', 'color', 'sizeChart', 'material', 'link', 'note', 'boughtAt'];
function openEdit(it = null, { status } = {}) {
  draft = it
    ? { ...it, productPhotos: [...(it.productPhotos || [])], modelPhotos: [...(it.modelPhotos || [])], photoPos: { ...(it.photoPos || {}) }, isNew: false }
    : { id: uid(), status: status || (settings.tab === 'wish' ? 'wish' : 'owned'), category: '', productPhotos: [], modelPhotos: [], myPhotos: [], photoPos: {}, currency: 'TWD', isNew: true };
  draft.addedPhotos = []; draft.removedPhotos = []; draft.sizes = []; draft.saved = false;
  const f = $('#editForm');
  f.reset();
  for (const k of FORM_FIELDS) if (f.elements[k]) f.elements[k].value = k === 'price' ? (draft.price || '') : (draft[k] || '');
  f.elements.currency.value = draft.currency || 'TWD';
  if (!draft.boughtAt) f.elements.boughtAt.value = todayISO();
  $('#editTitle').textContent = it ? '編輯' : '新增衣服';
  $('#btnRemove').classList.toggle('hidden', !it);
  setAiStatus(null);
  $('#sizesBox').classList.add('hidden');
  renderStatusSeg(); renderCatPicker(); renderFormPhotos(); checkDraftDup();
  openSheet('sheetEdit');
  $('#sheetEdit .sheet-body').scrollTop = 0;
}
function renderStatusSeg() {
  $$('#statusSeg .seg-btn').forEach(b => b.classList.toggle('active', b.dataset.status === draft.status));
  const ownedNow = draft.status === 'owned';
  $('#sizeLabel').textContent = ownedNow ? '買的尺寸' : '考慮的尺寸';
  $('#boughtField').classList.toggle('hidden', !ownedNow);
  $('#btnSave').textContent = ownedNow ? '收進衣櫥' : '加入考慮清單';
}
function renderCatPicker() {
  $('#catPicker').innerHTML = allCats().map(c =>
    `<button type="button" class="chip ${draft.category === c ? 'active' : ''}" data-pick-cat="${esc(c)}">${esc(c)}</button>`).join('');
}
function renderFormPhotos() {
  $$('#editForm [data-photos]').forEach(box => {
    const field = box.dataset.photos;
    box.innerHTML = `<button type="button" class="pre-add" data-add-form-photo="${field}"><span class="paw-img"></span>加照片</button>` +
      draft[field].map(id => `<div class="pre-ph"><button type="button" class="pre-pos" data-pos-form-photo="${field}:${id}" aria-label="調整位置"><img data-pid="${id}" alt=""${posStyle(draft, id)}></button><button type="button" class="pre-del" data-del-form-photo="${field}:${id}" aria-label="移除">×</button></div>`).join('');
    hydratePhotos(box);
  });
}
async function addFormPhotos(field, files) {
  const d = draft, added = [];
  for (const file of files) {
    try { const id = await storePhoto(file); d[field].push(id); d.addedPhotos.push(id); added.push(id); }
    catch (e) { toast(e.message); }
  }
  if (draft !== d) return;
  renderFormPhotos();
  // 賣家穿搭照：傳上去馬上調整位置
  if (field === 'modelPhotos' && added.length) openPosEdit('draft', added);
}
function removeFormPhoto(field, id) {
  draft[field] = draft[field].filter(x => x !== id);
  delete draft.photoPos[id];
  if (draft.addedPhotos.includes(id)) { draft.addedPhotos = draft.addedPhotos.filter(x => x !== id); deletePhotoRecords([id]); }
  else draft.removedPhotos.push(id);
  renderFormPhotos();
}
function discardDraft() {
  if (draft?.addedPhotos?.length) deletePhotoRecords(draft.addedPhotos);
}
function readForm() {
  const f = $('#editForm').elements;
  const v = k => f[k].value.trim();
  return {
    name: v('name'), seller: v('seller'), price: parsePrice(v('price')), currency: f.currency.value,
    size: v('size'), color: v('color'), sizeChart: f.sizeChart.value.trim(), material: v('material'),
    link: v('link'), note: f.note.value.trim(), boughtAt: v('boughtAt'),
  };
}

function setAiStatus(kind, html = '') {
  const el = $('#aiStatus');
  if (!kind) { el.classList.add('hidden'); el.innerHTML = ''; return; }
  el.className = `ai-status ${kind === 'busy' ? '' : kind}`;
  el.innerHTML = `<div class="avatar" ${kind === 'busy' ? '' : 'style="animation:none"'} aria-hidden="true"></div><div>${html}</div>`;
}

// 上傳商品圖只拿來讀資料、自動填寫，圖本身不存
async function handleShots(files) {
  files = [...files].filter(f => f.type.startsWith('image/') || /\.(heic|jpe?g|png|webp)$/i.test(f.name)).slice(0, MAX_SHOTS);
  if (!files.length) return;
  if (!settings.apiKey) {
    setAiStatus('err', `要自動讀出尺寸和價格，請先到 <b>設定</b> 填 Claude API Key。`);
    return;
  }
  $('#btnShot').disabled = true;
  setAiStatus('busy', `${esc(curCatName())}正在看這 ${files.length} 張圖…`);
  try {
    const imgs = await Promise.all(files.map(loadImage));
    const b64 = await Promise.all(imgs.map(async img => blobToBase64(await resizeBlob(img, 1568, 0.88))));
    const r = await readProductImages(b64);
    if (!r.is_clothing) { setAiStatus('err', '這幾張看起來不是衣服的商品圖，資料請手動填。'); return; }
    const filled = applyExtract(r);
    setAiStatus('ok', filled.length ? `讀到了：${filled.join('、')}。請確認一下有沒有讀錯。` : '沒有讀到新的資料。');
  } catch (e) {
    console.error(e);
    setAiStatus('err', `沒讀成功：${esc(e.message)}。資料請手動填。`);
  } finally {
    $('#btnShot').disabled = false;
  }
}
// 尺寸按鈕：跟「買的尺寸」欄位一樣的那顆亮起來
function syncSizeChips() {
  const v = $('#editForm').elements.size.value.trim();
  $$('#sizeChips [data-pick-size]').forEach(b => {
    const on = b.dataset.pickSize === v;
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', on);
  });
}
// 把讀到的資料填進表單的空白欄位，回傳填了哪些
function applyExtract(r) {
  const f = $('#editForm').elements;
  const filled = [];
  const put = (k, val, label) => { val = String(val || '').trim(); if (val && !f[k].value.trim()) { f[k].value = val; filled.push(label); } };
  put('name', r.name?.slice(0, 60), '名稱');
  put('seller', r.seller?.slice(0, 40), '賣家');
  if (r.price > 0 && !f.price.value.trim()) {
    f.price.value = Math.round(r.price); filled.push('價格');
    const cur = String(r.currency || '').toUpperCase();
    if (CURRENCY[cur]) f.currency.value = cur;
  }
  put('color', r.color?.slice(0, 20), '顏色');
  put('sizeChart', r.size_chart?.slice(0, 600), '尺寸表');
  put('material', r.material?.slice(0, 40), '材質');
  const extra = [r.model_info, r.features].map(s => String(s || '').trim()).filter(s => s && !f.note.value.includes(s));
  if (extra.length) { f.note.value = [f.note.value.trim(), ...extra].filter(Boolean).join('\n').slice(0, 300); filled.push('備註'); }
  if (r.category && !draft.category && allCats().includes(r.category)) { draft.category = r.category; renderCatPicker(); filled.push('分類'); }
  draft.sizes = (r.sizes || []).map(s => String(s).trim()).filter(Boolean).slice(0, 12);
  if (draft.sizes.length) {
    $('#sizesBox').classList.remove('hidden');
    $('#sizeChips').innerHTML = draft.sizes.map(s => `<button type="button" class="chip" data-pick-size="${esc(s)}">${esc(s)}</button>`).join('');
    syncSizeChips();
    filled.push('可選尺寸');
  }
  checkDraftDup();
  return filled;
}

/* 類似衣服提醒（表單裡） */
function simListHTML(list, { clickable = false } = {}) {
  return `<ul class="sim-list">${list.map(({ it, why }) => {
    const inner = `<span class="sim-ph">${thumbHTML(it)}</span><span class="sim-info"><b>${esc(it.name)}</b><small>${esc([it.seller, it.size && '買 ' + it.size, it.price && fmtPrice(it.price, it.currency)].filter(Boolean).join('・'))}</small>${why ? `<small>${esc(why)}</small>` : ''}</span>`;
    return `<li>${clickable ? `<button class="sim-btn" data-open="${it.id}">${inner}</button>` : inner}</li>`;
  }).join('')}</ul>`;
}
let dupTimer = null;
function checkDraftDup() {
  clearTimeout(dupTimer);
  dupTimer = setTimeout(() => {
    if (!draft) return;
    const probe = { ...draft, ...readForm() };
    const list = findSimilar(probe);
    draft.similar = list;
    const el = $('#dupWarn');
    el.classList.toggle('hidden', !list.length);
    if (list.length) {
      const same = list.some(r => r.same);
      el.innerHTML = `<p>🐾 <b>${same ? '衣櫥裡好像已經有這件了！' : `衣櫥裡已經有 ${list.length} 件類似的`}</b></p>${simListHTML(list)}`;
      hydratePhotos(el);
    }
  }, 250);
}
function confirmSimilar(list, verb = '確定要下標嗎？') {
  if (!list.length) return true;
  const names = list.slice(0, 4).map(r => `・${r.it.name}${r.it.size ? `（${r.it.size}）` : ''}`).join('\n');
  return confirm(`${curCatName()}提醒你：衣櫥裡已經有類似的\n${names}\n\n${verb}`);
}

async function saveEdit(e) {
  e.preventDefault();
  if (!draft) return;
  const v = readForm();
  if (!v.name) { toast('請填名稱'); return; }
  if (v.link && !/^https?:\/\//i.test(v.link)) v.link = 'https://' + v.link;
  const wasOwned = !draft.isNew && byId(draft.id)?.status === 'owned';
  const becomingOwned = draft.status === 'owned' && !wasOwned;
  if (becomingOwned && !confirmSimilar(findSimilar({ ...draft, ...v }), '確定要收進衣櫥嗎？')) return;

  const it = draft.isNew ? {} : byId(draft.id);
  if (!it) { closeSheets(); return; }
  Object.assign(it, v, {
    id: draft.id, status: draft.status, category: draft.category || '',
    productPhotos: draft.productPhotos, modelPhotos: draft.modelPhotos, myPhotos: draft.myPhotos || it.myPhotos || [],
    review: it.review || draft.review || { tags: [], text: '', like: 0 },
  });
  const keep = new Set(allPhotoIds(it));
  it.photoPos = Object.fromEntries(Object.entries(draft.photoPos || {}).filter(([id]) => keep.has(id)));
  if (draft.status === 'owned') it.boughtTs = v.boughtAt ? new Date(v.boughtAt).getTime() : (it.boughtTs || Date.now());
  else { delete it.boughtAt; delete it.boughtTs; }
  if (draft.isNew) { it.createdAt = Date.now(); items.push(it); }
  it.updatedAt = Date.now();
  if (draft.removedPhotos.length) deletePhotoRecords(draft.removedPhotos);
  draft.saved = true;
  if (!saveItems()) return;
  const isNew = draft.isNew;
  if (settings.tab !== 'outfits' && settings.tab !== it.status) { settings.tab = it.status; saveSettings(); }
  closeSheets();
  renderAll();
  toast(isNew ? (it.status === 'owned' ? '收進衣櫥了' : '加進考慮清單了') : '已儲存');
  openDetail(it.id);
}

async function removeItem(it) {
  if (!confirm(`確定要刪除「${it.name}」？照片和心得會一起刪除。`)) return;
  await deletePhotoRecords(allPhotoIds(it));
  items = items.filter(x => x.id !== it.id);
  saveItems();
  // 也從搭配裡拿掉
  if (outfitsWith(it.id).length) {
    outfits.forEach(o => { o.itemIds = o.itemIds.filter(x => x !== it.id); });
    saveOutfits();
  }
  closeSheets(); // 編輯中新加、還沒存的照片會一起清掉
  renderAll();
  toast('已刪除');
}

/* =========================================================
   詳情
   ========================================================= */
function openDetail(id) {
  const it = byId(id);
  if (!it) return;
  // 從搭配頁點進來就留在搭配頁
  if (settings.tab !== 'outfits' && settings.tab !== it.status) { settings.tab = it.status; saveSettings(); renderAll(); }
  openDetailId = id;
  renderDetail(it);
  openSheet('sheetDetail');
  $('#detailBody').scrollTop = 0;
}

function coverHTML(it) {
  const ids = (it.productPhotos || []).length ? it.productPhotos : (it.modelPhotos || []);
  const field = (it.productPhotos || []).length ? 'productPhotos' : 'modelPhotos';
  if (!ids.length) return `<div class="cover"><div class="cover-empty">${clothArt(it.category)}</div></div>`;
  // 跟卡片一樣用 3:4 的框，套用調整過的位置和縮放
  return `<div class="cover">
    <div class="cover-track">${ids.map((id, i) => `<button class="cover-slide" data-view="${field}:${i}"><span class="cover-frame"><img data-pid="${id}" data-kind="full" alt=""${posStyle(it, id)}></span></button>`).join('')}</div>
    ${ids.length > 1 ? `<span class="cover-count">${ids.length} 張</span>` : ''}
    <button type="button" class="cover-adjust" data-cover-adjust="${field}">✥ 調整照片</button>
  </div>`;
}
function photosHTML(it, field, addLabel) {
  const ids = it[field] || [];
  return `<div class="photos">
    ${ids.map((id, i) => `<button class="ph" data-view="${field}:${i}"><img data-pid="${id}" alt=""${posStyle(it, id)}></button>`).join('')}
    ${addLabel ? `<button class="add-ph" data-add-photo="${field}"><span class="paw-img"></span>${addLabel}</button>` : ''}
  </div>`;
}
function evalCardHTML(it) {
  const ev = it.evaluation;
  if (!ev) return '';
  const cls = VERDICTS[ev.verdict];
  const sims = ev.similar.map(s => ({ it: byId(s.id), why: s.reason })).filter(s => s.it);
  const styleWith = ids => ids.map(byId).filter(Boolean).map(o => `<button data-open="${o.id}" aria-label="${esc(o.name)}">${thumbHTML(o)}</button>`).join('');
  return `<div class="eval-card">
    <div class="eval-top">
      <div class="avatar" aria-hidden="true"></div>
      <div><span class="verdict ${cls}">${esc(ev.verdict)}</span><br>${miniPaws(ev.score)}</div>
    </div>
    <p class="eval-sum">${esc(ev.summary)}</p>
    ${sims.length ? `<h5>衣櫥裡類似的</h5>${simListHTML(sims, { clickable: true })}` : ''}
    ${ev.sizeAdvice ? `<h5>尺寸建議</h5><p>${esc(ev.sizeAdvice)}</p>` : ''}
    ${ev.styling.length ? `<h5>穿搭建議</h5>${ev.styling.map(s => `<div class="style-idea"><p>${esc(s.idea)}</p>${s.withIds.length ? `<div class="style-with">${styleWith(s.withIds)}</div>` : ''}</div>`).join('')}` : ''}
    ${ev.concerns.length ? `<h5>要注意</h5><ul>${ev.concerns.map(c => `<li>${esc(c)}</li>`).join('')}</ul>` : ''}
    <div class="eval-foot">${fmtDate(ev.at)} 評估${!hasProfile() ? '・還沒填身形資料，尺寸建議比較粗略' : ''}</div>
  </div>`;
}
function reviewHTML(it) {
  const r = it.review || { tags: [], text: '', like: 0 };
  const tags = [...new Set([...settings.tags, ...(r.tags || [])])];
  return `<div class="box review-box">
    <div class="review-tags">${tags.map(t => `<button class="rtag ${r.tags?.includes(t) ? 'on' : ''}" data-rtag="${esc(t)}" aria-pressed="${!!r.tags?.includes(t)}">${esc(t)}</button>`).join('')}</div>
    <div class="inline-add"><input id="newTag" maxlength="10" placeholder="自己加一個按鈕，如：容易皺" /><button type="button" class="chip-btn" id="btnNewTag">加入</button></div>
    <div class="paws" id="likePaws"></div>
    <textarea class="note-area" id="reviewText" rows="4" maxlength="1000" placeholder="穿起來的感覺、洗過之後、適合什麼場合…">${esc(r.text || '')}</textarea>
    <div class="saved-hint" id="reviewHint">${r.at ? `${fmtDate(r.at)} 更新` : '按按鈕或打字都會自動存'}</div>
  </div>`;
}
function renderDetail(it) {
  const body = $('#detailBody');
  const isOwned = it.status === 'owned';
  const sub = [
    it.price ? `<span class="price">${fmtPrice(it.price, it.currency)}</span>` : '',
    it.seller ? `<span>${esc(it.seller)}</span>` : '',
    `<span class="tag outline">${esc(it.category || '未分類')}</span>`,
    it.size ? `<span>${isOwned ? '買' : '考慮'} ${esc(it.size)}</span>` : '',
  ].join('');
  const specs = [
    ['尺寸表', it.sizeChart], ['顏色', it.color], ['材質', it.material], ['備註', it.note],
    [isOwned ? '購買日期' : '加入日期', isOwned ? (it.boughtTs ? fmtDate(it.boughtTs) : '') : fmtDate(it.createdAt)],
  ].filter(([, v]) => v);
  const sims = findSimilar(it);
  const busy = evaluatingId === it.id;

  body.innerHTML = `
    ${coverHTML(it)}
    <div class="d-head">
      <h2 class="d-name" id="dName">${esc(it.name)}</h2>
      <div class="d-head-act"><button class="chip-btn" data-edit="${it.id}">編輯</button></div>
    </div>
    <div class="d-sub">${sub}</div>
    ${it.link ? `<a class="d-link" href="${esc(it.link)}" target="_blank" rel="noopener"><svg viewBox="0 0 24 24"><use href="#i-link"/></svg><span>${esc(it.link.replace(/^https?:\/\/(www\.)?/, ''))}</span></a>` : ''}
    ${specs.length ? `<dl class="specs">${specs.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('')}</dl>` : ''}

    ${!isOwned ? `
      <button class="eval-cta" id="btnEval" ${busy ? 'disabled' : ''}>
        <div class="avatar" aria-hidden="true"></div>
        <div><b>${busy ? `${esc(curCatName())}評估中…` : it.evaluation ? '重新評估' : '評估要不要下標'}</b>
        <small>${busy ? '正在比對衣櫥和你的身形，大約 20–40 秒' : '比對衣櫥裡的衣服、身形資料和以前的穿著心得'}</small></div>
      </button>
      ${evalCardHTML(it)}` : ''}

    ${sims.length && !(it.evaluation && !isOwned) ? `
      <div class="d-section">
        <h4>衣櫥裡類似的 <span class="en">Look Alike</span></h4>
        <div class="box">${simListHTML(sims, { clickable: true })}</div>
      </div>` : ''}

    ${isOwned ? `
      <div class="d-section">
        <h4>穿後心得 <span class="en">How It Fits</span></h4>
        ${reviewHTML(it)}
      </div>
      <div class="d-section">
        <h4>我的穿搭照 <span class="en">My Outfits</span></h4>
        ${photosHTML(it, 'myPhotos', '加穿搭照')}
      </div>
      <div class="d-section">
        <h4>喵的搭配 <span class="en">Outfits</span></h4>
        <div class="d-outfits">
          ${outfitsWith(it.id).map(o => `<button class="chip" data-goto-outfit="${o.id}">${esc(o.name)}</button>`).join('')}
          <button class="chip-btn" data-new-outfit-with="${it.id}">＋ 用這件搭一套</button>
        </div>
      </div>` : ''}

    <div class="d-section">
      <h4>賣家穿搭照 <span class="en">Seller's Look</span></h4>
      ${photosHTML(it, 'modelPhotos', '加賣家照')}
    </div>
    ${(it.productPhotos || []).length ? `
      <div class="d-section">
        <h4>商品圖 <span class="en">Product</span></h4>
        ${photosHTML(it, 'productPhotos', '')}
      </div>` : ''}

    ${!isOwned ? `<button class="bought-btn" id="btnBought">我下標了，移到衣櫥</button>` : ''}
    <button class="remove-item" data-remove="${it.id}">刪除這件</button>`;

  hydratePhotos(body);
  if (isOwned) bindReview(it);
}

function bindReview(it) {
  it.review = it.review || { tags: [], text: '', like: 0 };
  const hint = $('#reviewHint');
  const touch = () => { it.review.at = Date.now(); saveItems(); hint.textContent = '已自動儲存'; renderGrid(); };
  mountPaws($('#likePaws'), it.review.like || 0, LIKE_LABELS, v => { it.review.like = v; touch(); });
  let t = null;
  $('#reviewText').addEventListener('input', e => {
    clearTimeout(t);
    hint.textContent = '…';
    t = setTimeout(() => { it.review.text = e.target.value.trim(); touch(); }, 500);
  });
  const addTag = () => {
    const inp = $('#newTag');
    const name = inp.value.trim();
    if (!name) return;
    if (!settings.tags.includes(name)) { settings.tags.push(name); saveSettings(); }
    if (!it.review.tags.includes(name)) it.review.tags.push(name);
    touch();
    renderDetail(it);
  };
  $('#btnNewTag').onclick = addTag;
  $('#newTag').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); addTag(); } });
}
function toggleReviewTag(it, tag, btn) {
  const tags = it.review.tags;
  const i = tags.indexOf(tag);
  if (i >= 0) tags.splice(i, 1); else tags.push(tag);
  btn.classList.toggle('on', i < 0);
  btn.setAttribute('aria-pressed', i < 0);
  it.review.at = Date.now();
  saveItems(); renderGrid();
  $('#reviewHint').textContent = '已自動儲存';
}

async function runEvaluate(it) {
  if (!settings.apiKey) { toast('要先在設定填 Claude API Key 才能評估'); openSettings(); return; }
  evaluatingId = it.id;
  renderDetail(it);
  try {
    it.evaluation = await evaluateItem(it);
    saveItems();
    toast(`${curCatName()}評估好了`);
  } catch (e) {
    console.error(e);
    toast(`評估失敗：${e.message}`, 4000);
  } finally {
    evaluatingId = null;
    renderAll();
    if (openDetailId === it.id) {
      renderDetail(it);
      const card = $('#detailBody .eval-card');
      if (card) card.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }
}

function markBought(it) {
  if (!confirmSimilar(findSimilar(it))) return;
  it.status = 'owned';
  it.boughtAt = todayISO();
  it.boughtTs = Date.now();
  it.review = it.review || { tags: [], text: '', like: 0 };
  it.myPhotos = it.myPhotos || [];
  saveItems();
  settings.tab = 'owned'; saveSettings();
  renderAll();
  renderDetail(it);
  $('#detailBody').scrollTop = 0;
  toast('收進衣櫥了！穿過之後記得寫心得');
}

async function addDetailPhotos(field, files) {
  const it = byId(openDetailId);
  if (!it) return;
  const added = [];
  for (const file of files) {
    try { const id = await storePhoto(file); (it[field] = it[field] || []).push(id); added.push(id); }
    catch (e) { toast(e.message); }
  }
  if (!added.length) return;
  saveItems(); renderAll();
  refreshDetail(it);
  if (field === 'modelPhotos') openPosEdit(it.id, added);
  else toast(`加了 ${added.length} 張照片`);
}

/* ---------- 照片檢視 ---------- */
function openViewer(it, field, index = 0) {
  showViewer([...(it[field] || [])], index, { itemId: it.id, field });
}
// 搭配的實穿照：可以加照片、刪照片，不用調整位置
function openOutfitViewer(o, index = 0) {
  showViewer([...(o.photos || [])], index, { outfitId: o.id });
}
function showViewer(ids, index, meta) {
  if (!ids.length) return;
  index = Math.max(0, Math.min(ids.length - 1, index));
  viewing = { ...meta, ids, index: -1 };
  $('#btnPosPhoto').classList.toggle('hidden', !!meta.outfitId);
  $('#btnAddViewerPhoto').classList.toggle('hidden', !meta.outfitId);
  const track = $('#viewerTrack');
  track.innerHTML = ids.map(id => `<div class="viewer-slide"><img data-pid="${id}" data-kind="full" alt=""></div>`).join('');
  $('#viewer').classList.remove('hidden');
  hydratePhotos(track);
  track.onscroll = syncViewer;
  track.scrollLeft = index * track.clientWidth;
  syncViewer();
}
function syncViewer() {
  if (!viewing) return;
  const track = $('#viewerTrack');
  const n = viewing.ids.length;
  const i = Math.max(0, Math.min(n - 1, Math.round(track.scrollLeft / Math.max(1, track.clientWidth))));
  if (i === viewing.index) return;
  viewing.index = i;
  $('#viewerCount').textContent = n > 1 ? `${i + 1} / ${n}` : '';
  $$('[data-viewer-nav]').forEach(b => { b.disabled = b.dataset.viewerNav === '-1' ? i === 0 : i === n - 1; b.classList.toggle('hidden', n < 2); });
}
async function deleteViewingPhoto() {
  if (!viewing || !confirm('刪除這張照片？')) return;
  if (viewing.outfitId) {
    const { outfitId, ids, index } = viewing;
    const o = outfits.find(x => x.id === outfitId);
    if (!o) return closeOverlays();
    await deletePhotoRecords([ids[index]]);
    o.photos = (o.photos || []).filter(id => id !== ids[index]);
    saveOutfits(); renderAll();
    toast('照片已刪除');
    if (o.photos.length) openOutfitViewer(o, Math.min(index, o.photos.length - 1)); else closeOverlays();
    return;
  }
  const { itemId, field, ids, index } = viewing;
  const it = byId(itemId);
  if (!it) return closeOverlays();
  await deletePhotoRecords([ids[index]]);
  it[field] = (it[field] || []).filter(id => id !== ids[index]);
  if (it.photoPos) delete it.photoPos[ids[index]];
  saveItems(); renderAll();
  if (openDetailId === it.id) { const top = $('#detailBody').scrollTop; renderDetail(it); $('#detailBody').scrollTop = top; }
  toast('照片已刪除');
  if (it[field].length) openViewer(it, field, Math.min(index, it[field].length - 1)); else closeOverlays();
}

function refreshDetail(it) {
  if (openDetailId !== it.id) return;
  const top = $('#detailBody').scrollTop;
  const left = $('#detailBody .cover-track')?.scrollLeft || 0;
  renderDetail(it);
  $('#detailBody').scrollTop = top;
  const track = $('#detailBody .cover-track');
  if (track) track.scrollLeft = left;
}

/* ---------- 照片位置：卡片的 3:4 框裡要顯示照片的哪一塊 ---------- */
// it.photoPos = { 照片id: { x, y, z } }；x、y 是 0–100 的位置，z 是放大倍數
function posStyle(owner, id) {
  const p = owner?.photoPos?.[id];
  if (!p) return '';
  const xy = `${p.x}% ${p.y}%`;
  return ` style="object-position:${xy}${p.z > 1.001 ? `;transform:scale(${p.z});transform-origin:${xy}` : ''}"`;
}
let pe = null; // { owner: 'draft' 或衣服 id, ids, index, x, y, z, movX, movY }
const peOwner = () => !pe ? null : pe.owner === 'draft' ? draft : byId(pe.owner);

async function openPosEdit(owner, ids, index = 0) {
  pe = { owner, ids, index, x: 50, y: 50, z: 1, movX: 0, movY: 0 };
  const o = peOwner();
  if (!o) { pe = null; return; }
  const id = ids[index];
  const u = await photoURL(id, 'full');
  if (!u || !pe || pe.ids[pe.index] !== id) return;
  Object.assign(pe, o.photoPos?.[id] || {});
  $$('.overlay').forEach(x => x.classList.add('hidden')); viewing = null;
  $('#peCount').textContent = ids.length > 1 ? `第 ${index + 1} / ${ids.length} 張` : '';
  $('#peOk').textContent = index < ids.length - 1 ? '下一張' : '確定';
  const img = $('#peImg');
  img.src = u;
  $('#posEdit').classList.remove('hidden');
  try { await img.decode(); } catch {}
  measurePosEdit();
}
// 照片鋪滿框（cover）再乘上放大倍數後，左右、上下各超出框多少像素＝可以拖動的範圍
function measurePosEdit() {
  if (!pe) return;
  const img = $('#peImg'), frame = $('#peFrame');
  const fw = frame.clientWidth, fh = frame.clientHeight;
  const nw = img.naturalWidth || 1, nh = img.naturalHeight || 1;
  const s = Math.max(fw / nw, fh / nh);
  pe.movX = Math.max(0, nw * s * pe.z - fw);
  pe.movY = Math.max(0, nh * s * pe.z - fh);
  applyPosEdit();
}
function applyPosEdit() {
  if (!pe) return;
  pe.z = Math.max(1, Math.min(3, pe.z));
  pe.x = Math.max(0, Math.min(100, pe.x));
  pe.y = Math.max(0, Math.min(100, pe.y));
  const img = $('#peImg'), xy = `${pe.x}% ${pe.y}%`;
  img.style.objectPosition = xy;
  img.style.transformOrigin = xy;
  img.style.transform = `scale(${pe.z})`;
  $('#peZoom').value = pe.z;
}
function nextPosEdit() {
  if (!pe) return;
  if (pe.index < pe.ids.length - 1) openPosEdit(pe.owner, pe.ids, pe.index + 1);
  else { pe = null; closeOverlays(); }
}
function commitPosEdit() {
  const o = peOwner();
  if (!o) { pe = null; return closeOverlays(); }
  const id = pe.ids[pe.index];
  const r = v => Math.round(v * 10) / 10;
  o.photoPos = o.photoPos || {};
  if (Math.abs(pe.x - 50) < .5 && Math.abs(pe.y - 50) < .5 && pe.z < 1.01) delete o.photoPos[id];
  else o.photoPos[id] = { x: r(pe.x), y: r(pe.y), z: Math.round(pe.z * 100) / 100 };
  if (pe.owner === 'draft') renderFormPhotos();
  else { saveItems(); renderAll(); refreshDetail(o); }
  nextPosEdit();
}
function bindPosEdit() {
  const frame = $('#peFrame');
  const pts = new Map();
  let g = null; // 手勢開始時的狀態
  const begin = () => {
    const ps = [...pts.values()];
    g = { x: pe.x, y: pe.y, z: pe.z, cx: ps.reduce((a, p) => a + p.x, 0) / ps.length, cy: ps.reduce((a, p) => a + p.y, 0) / ps.length,
      d: ps.length > 1 ? Math.hypot(ps[0].x - ps[1].x, ps[0].y - ps[1].y) : 0 };
  };
  frame.addEventListener('pointerdown', e => {
    if (!pe) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    try { frame.setPointerCapture(e.pointerId); } catch {}
    frame.classList.add('dragging');
    begin();
  });
  frame.addEventListener('pointermove', e => {
    if (!pe || !g || !pts.has(e.pointerId)) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const ps = [...pts.values()];
    if (ps.length > 1 && g.d) {
      pe.z = g.z * Math.hypot(ps[0].x - ps[1].x, ps[0].y - ps[1].y) / g.d;
      measurePosEdit();
    }
    const cx = ps.reduce((a, p) => a + p.x, 0) / ps.length, cy = ps.reduce((a, p) => a + p.y, 0) / ps.length;
    // 手指往右拖＝照片往右移＝看到比較左邊的部分
    if (pe.movX > 1) pe.x = g.x - (cx - g.cx) / pe.movX * 100;
    if (pe.movY > 1) pe.y = g.y - (cy - g.cy) / pe.movY * 100;
    applyPosEdit();
  });
  const end = e => {
    pts.delete(e.pointerId);
    if (pts.size) begin(); else { g = null; frame.classList.remove('dragging'); }
  };
  frame.addEventListener('pointerup', end);
  frame.addEventListener('pointercancel', end);
  frame.addEventListener('wheel', e => { if (!pe) return; e.preventDefault(); pe.z *= e.deltaY < 0 ? 1.08 : 1 / 1.08; measurePosEdit(); }, { passive: false });
  $('#peZoom').addEventListener('input', e => { if (!pe) return; pe.z = +e.target.value; measurePosEdit(); });
  $('#peReset').addEventListener('click', () => { if (!pe) return; Object.assign(pe, { x: 50, y: 50, z: 1 }); measurePosEdit(); });
  $('#peSkip').addEventListener('click', nextPosEdit);
  $('#peOk').addEventListener('click', commitPosEdit);
  window.addEventListener('resize', measurePosEdit);
}

/* =========================================================
   我的身形 / 設定
   ========================================================= */
function openProfile() {
  const f = $('#profileForm');
  f.reset();
  for (const el of f.elements) if (el.name) el.value = profile[el.name] || '';
  openSheet('sheetProfile');
}
function saveProfileForm(e) {
  e.preventDefault();
  const f = $('#profileForm');
  profile = {};
  for (const el of f.elements) if (el.name && el.value.trim()) profile[el.name] = el.value.trim();
  saveProfile();
  closeSheets(); renderAll();
  toast('身形資料存好了');
}

function openSettings() {
  $('#apiKey').value = settings.apiKey;
  $('#modelSel').value = settings.model;
  $('#catNames').innerHTML = THEMES.map((t, i) => `
    <label><span class="avatar" style="--head:url('assets/cats/${t.id}-head.jpg')"></span>
    <input data-cat-name="${i}" maxlength="8" value="${esc(settings.catNames[i])}" aria-label="第 ${i + 1} 隻貓的名字" /></label>`).join('');
  renderManage();
  openSheet('sheetSettings');
}
function renderManage() {
  $('#catManage').innerHTML = settings.cats.map(c => `<button type="button" class="chip" data-del-cat="${esc(c)}">${esc(c)}<span class="x">×</span></button>`).join('');
  $('#tagManage').innerHTML = settings.tags.map(t => `<button type="button" class="chip" data-del-tag="${esc(t)}">${esc(t)}<span class="x">×</span></button>`).join('');
}
function addCategory(name) {
  name = String(name || '').trim().slice(0, 8);
  if (!name) return false;
  if (!settings.cats.includes(name)) { settings.cats.push(name); saveSettings(); }
  return name;
}

async function exportData() {
  toast('正在打包備份…');
  const photos = {};
  for (const id of everyPhotoId()) {
    const rec = await photoDB.get(id).catch(() => null);
    if (rec) photos[id] = { full: await blobToDataURL(rec.full), createdAt: rec.createdAt };
  }
  const { apiKey, ...set } = settings;
  const blob = new Blob([JSON.stringify({ app: 'meowcloset', version: 1, exportedAt: Date.now(), items, outfits, profile, settings: set, photos })], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `喵衣櫥備份-${todayISO()}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
async function importData(file) {
  try {
    const j = JSON.parse(await file.text());
    if (j.app !== 'meowcloset' || !Array.isArray(j.items)) throw new Error('這不是喵衣櫥的備份檔');
    const nOut = Array.isArray(j.outfits) ? j.outfits.length : 0;
    if (!confirm(`備份裡有 ${j.items.length} 件衣服${nOut ? `、${nOut} 組搭配` : ''}。匯入會取代目前的資料，確定嗎？`)) return;
    await deletePhotoRecords(everyPhotoId());
    for (const [id, p] of Object.entries(j.photos || {})) {
      const full = await (await fetch(p.full)).blob();
      const img = await loadImage(full);
      await photoDB.put({ id, full, thumb: await resizeBlob(img, 520, 0.82), createdAt: p.createdAt || Date.now() });
    }
    items = j.items; profile = j.profile || {};
    outfits = Array.isArray(j.outfits) ? j.outfits : [];
    settings = Object.assign(settings, j.settings || {}, { apiKey: settings.apiKey });
    saveItems(); saveProfile(); saveSettings(); saveOutfits();
    applyTheme(settings.theme);
    closeSheets(); renderAll();
    toast('匯入完成');
  } catch (e) { toast('匯入失敗：' + e.message, 4000); }
}

let toastTimer;
function toast(msg, ms = 2600) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), ms);
}

/* =========================================================
   事件
   ========================================================= */
function bindEvents() {
  $('#catSwitch').addEventListener('click', e => {
    const b = e.target.closest('[data-theme-btn]'); if (!b) return;
    applyTheme(b.dataset.themeBtn, { announce: true }); saveSettings();
  });
  $$('.tab').forEach(b => b.addEventListener('click', () => {
    settings.tab = b.dataset.tab; filter.cat = '全部'; saveSettings(); renderAll();
  }));
  $('#q').addEventListener('input', e => { filter.q = e.target.value; renderGrid(); });
  $('#sortSel').addEventListener('change', e => { filter.sort = e.target.value; renderGrid(); });
  $('#catFilter').addEventListener('click', e => {
    const b = e.target.closest('[data-cat]'); if (!b) return;
    filter.cat = b.dataset.cat; renderCatFilter(); renderGrid();
  });

  // 任何地方的 data-open 都是打開那件衣服
  document.addEventListener('click', e => {
    const o = e.target.closest('[data-open]');
    if (o && !o.closest('#sheetEdit')) { closeOverlays(); openDetail(o.dataset.open); return; }
    if (e.target.closest('[data-open-profile]')) openProfile();
  });

  $('#btnAdd').addEventListener('click', () => settings.tab === 'outfits' ? openOutfitEdit(null) : openEdit(null));

  // ----- 喵的搭配 -----
  $('#outfitList').addEventListener('click', e => {
    const b = e.target.closest('[data-edit-outfit]');
    if (b) { openOutfitEdit(outfits.find(o => o.id === b.dataset.editOutfit)); return; }
    const ph = e.target.closest('[data-outfit-photos]');
    if (ph) {
      const o = outfits.find(x => x.id === ph.dataset.outfitPhotos);
      if (!o) return;
      if ((o.photos || []).length) openOutfitViewer(o); else pickOutfitPhotos(o.id);
    }
  });
  $('#outfitPhotoInput').addEventListener('change', e => {
    const fs = [...e.target.files]; e.target.value = '';
    addOutfitPhotos(e.target.dataset.outfit, fs);
  });
  $('#ofPick').addEventListener('click', e => { const b = e.target.closest('[data-pick-item]'); if (b) toggleOutfitItem(b.dataset.pickItem); });
  $('#ofSelected').addEventListener('click', e => { const b = e.target.closest('[data-unpick]'); if (b) toggleOutfitItem(b.dataset.unpick); });
  $('#ofCats').addEventListener('click', e => {
    const b = e.target.closest('[data-of-cat]'); if (!b || !odraft) return;
    odraft.cat = b.dataset.ofCat; renderOutfitPicker();
  });
  $('#outfitForm').addEventListener('submit', saveOutfit);
  $('#btnRemoveOutfit').addEventListener('click', removeOutfit);
  bindOutfitDrag();
  $('#btnProfile').addEventListener('click', openProfile);
  $('#btnSettings').addEventListener('click', openSettings);
  $('#backdrop').addEventListener('click', closeSheets);
  $$('.sheet').forEach(s => enableSwipeToClose(s, { fromBody: s.id !== 'sheetEdit' && s.id !== 'sheetOutfit' }));
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    if ($$('.overlay').some(o => !o.classList.contains('hidden'))) closeOverlays(); else closeSheets();
  });

  // ----- 新增 / 編輯表單 -----
  $('#statusSeg').addEventListener('click', e => {
    const b = e.target.closest('[data-status]'); if (!b || !draft) return;
    draft.status = b.dataset.status; renderStatusSeg();
  });
  $('#btnShot').addEventListener('click', () => $('#shotInput').click());
  $('#shotInput').addEventListener('change', e => { const fs = [...e.target.files]; e.target.value = ''; handleShots(fs); });
  $('#catPicker').addEventListener('click', e => {
    const b = e.target.closest('[data-pick-cat]'); if (!b) return;
    draft.category = draft.category === b.dataset.pickCat ? '' : b.dataset.pickCat;
    renderCatPicker(); checkDraftDup();
  });
  const addCatFromForm = () => {
    const name = addCategory($('#customCat').value);
    if (!name) return;
    draft.category = name; $('#customCat').value = '';
    renderCatPicker(); checkDraftDup();
  };
  $('#btnAddCat').addEventListener('click', addCatFromForm);
  $('#customCat').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); addCatFromForm(); } });
  $('#sizeChips').addEventListener('click', e => {
    const b = e.target.closest('[data-pick-size]'); if (!b) return;
    const inp = $('#editForm').elements.size;
    // 再點一次同一個尺寸就取消
    inp.value = inp.value.trim() === b.dataset.pickSize ? '' : b.dataset.pickSize;
    syncSizeChips();
  });
  $('#editForm').addEventListener('input', e => {
    if (['name', 'color', 'seller'].includes(e.target.name)) checkDraftDup();
    if (e.target.name === 'size') syncSizeChips();
  });
  $('#editForm').addEventListener('click', e => {
    const add = e.target.closest('[data-add-form-photo]');
    if (add) { const inp = $('#formPhotoInput'); inp.dataset.field = add.dataset.addFormPhoto; inp.click(); return; }
    const del = e.target.closest('[data-del-form-photo]');
    if (del) { const [field, id] = del.dataset.delFormPhoto.split(':'); removeFormPhoto(field, id); return; }
    const pos = e.target.closest('[data-pos-form-photo]');
    if (pos) { const [field, id] = pos.dataset.posFormPhoto.split(':'); openPosEdit('draft', [id]); }
  });
  $('#formPhotoInput').addEventListener('change', e => { const fs = [...e.target.files]; e.target.value = ''; if (draft) addFormPhotos(e.target.dataset.field, fs); });
  $('#editForm').addEventListener('submit', saveEdit);
  $('#btnRemove').addEventListener('click', () => { const it = draft && byId(draft.id); if (it) removeItem(it); });

  // ----- 詳情 -----
  $('#detailBody').addEventListener('click', e => {
    const it = byId(openDetailId); if (!it) return;
    const t = e.target;
    if (t.closest('[data-edit]')) { const id = it.id; closeSheets(); openEdit(byId(id)); return; }
    if (t.closest('[data-remove]')) { removeItem(it); return; }
    if (t.closest('#btnEval')) { runEvaluate(it); return; }
    if (t.closest('#btnBought')) { markBought(it); return; }
    const rt = t.closest('[data-rtag]');
    if (rt) { toggleReviewTag(it, rt.dataset.rtag, rt); return; }
    const go = t.closest('[data-goto-outfit]');
    if (go) { showOutfit(go.dataset.gotoOutfit); return; }
    if (t.closest('[data-new-outfit-with]')) { const id = it.id; closeSheets(); openOutfitEdit(null, { itemIds: [id] }); return; }
    const ca = t.closest('[data-cover-adjust]');
    if (ca) {
      const ids = it[ca.dataset.coverAdjust] || [];
      const track = $('#detailBody .cover-track');
      const i = track ? Math.round(track.scrollLeft / Math.max(1, track.clientWidth)) : 0;
      if (ids.length) openPosEdit(it.id, [ids[Math.max(0, Math.min(ids.length - 1, i))]]);
      return;
    }
    const v = t.closest('[data-view]');
    if (v) { const [field, i] = v.dataset.view.split(':'); openViewer(it, field, +i); return; }
    const add = t.closest('[data-add-photo]');
    if (add) { const inp = $('#detailPhotoInput'); inp.dataset.field = add.dataset.addPhoto; inp.click(); }
  });
  $('#detailPhotoInput').addEventListener('change', e => { const fs = [...e.target.files]; e.target.value = ''; addDetailPhotos(e.target.dataset.field, fs); });

  // ----- 照片檢視 -----
  $$('[data-close-overlay]').forEach(b => b.addEventListener('click', closeOverlays));
  $$('[data-viewer-nav]').forEach(b => b.addEventListener('click', () => {
    const track = $('#viewerTrack'); track.scrollBy({ left: +b.dataset.viewerNav * track.clientWidth, behavior: 'smooth' });
  }));
  $('#btnDelPhoto').addEventListener('click', deleteViewingPhoto);
  $('#btnPosPhoto').addEventListener('click', () => { if (viewing?.itemId) openPosEdit(viewing.itemId, [viewing.ids[viewing.index]]); });
  $('#btnAddViewerPhoto').addEventListener('click', () => { if (viewing?.outfitId) pickOutfitPhotos(viewing.outfitId); });
  bindPosEdit();

  // ----- 身形 / 設定 -----
  $('#profileForm').addEventListener('submit', saveProfileForm);
  $('#btnSetAddCat').addEventListener('click', () => { if (addCategory($('#setNewCat').value)) { $('#setNewCat').value = ''; renderManage(); renderAll(); } });
  $('#btnSetAddTag').addEventListener('click', () => {
    const t = $('#setNewTag').value.trim().slice(0, 10);
    if (t && !settings.tags.includes(t)) { settings.tags.push(t); saveSettings(); }
    $('#setNewTag').value = ''; renderManage();
  });
  $('#catManage').addEventListener('click', e => {
    const b = e.target.closest('[data-del-cat]'); if (!b) return;
    if (settings.cats.length <= 1) { toast('至少要留一個分類'); return; }
    const c = b.dataset.delCat;
    const n = items.filter(it => it.category === c).length;
    if (n && !confirm(`還有 ${n} 件衣服是「${c}」，刪掉分類後它們會保留原本的分類名稱。確定？`)) return;
    settings.cats = settings.cats.filter(x => x !== c); saveSettings(); renderManage(); renderAll();
  });
  $('#tagManage').addEventListener('click', e => {
    const b = e.target.closest('[data-del-tag]'); if (!b) return;
    settings.tags = settings.tags.filter(x => x !== b.dataset.delTag); saveSettings(); renderManage();
  });
  $('#btnSaveSettings').addEventListener('click', () => {
    settings.apiKey = $('#apiKey').value.trim();
    settings.model = $('#modelSel').value;
    $$('[data-cat-name]').forEach(inp => { settings.catNames[+inp.dataset.catName] = inp.value.trim() || THEMES[+inp.dataset.catName].name; });
    saveSettings(); renderCatSwitch(); closeSheets();
    toast('設定已儲存');
  });
  $('#btnExport').addEventListener('click', exportData);
  $('#importFile').addEventListener('change', e => { const f = e.target.files[0]; e.target.value = ''; if (f) importData(f); });
}

/* =========================================================
   啟動
   ========================================================= */
function boot() {
  applyTheme(settings.theme);
  bindEvents();
  renderAll();
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).catch(e => console.warn('SW', e));
  }
}

/* ---------- 自動更新：每次切回 App 都檢查新版，裝好就重新載入（正在編輯時等離開再載入） ---------- */
const APP_VERSION = 'v1.7';
let reloadPending = false;
if ('serviceWorker' in navigator) {
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController) return;
    if (draft || openDetailId) reloadPending = true; else location.reload();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') navigator.serviceWorker.getRegistration().then(r => r && r.update()).catch(() => {});
    else if (reloadPending) location.reload();
  });
}
{
  const last = localStorage.getItem('meowcloset.version');
  if (last !== APP_VERSION) {
    localStorage.setItem('meowcloset.version', APP_VERSION);
    if (last) setTimeout(() => toast(`已更新到新版 ${APP_VERSION}`), 800);
  }
}

boot();
