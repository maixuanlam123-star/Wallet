/**
 * THU CHI GIA ĐÌNH – máy chủ Google Apps Script
 * Gắn với Google Sheet "Thu chi gia đình".
 * Cài đặt: Tiện ích mở rộng → Apps Script → dán toàn bộ file này → Lưu
 *          → chạy hàm capQuyen một lần (cấp quyền) → Triển khai → Ứng dụng web
 *          (Thực thi với tư cách: Tôi · Ai có quyền truy cập: Bất kỳ ai).
 * Mật khẩu ban đầu: chạy capQuyen (hoặc datLaiMatKhau) → Nhật ký thực thi hiện MÃ MỘT LẦN, dùng trong 30 phút.
 * Khoá Gemini: nhập trong app (chọn ảnh bill khi chưa có khoá thì app tự hỏi). Không cần sửa file này.
 */

var VER = '01/01/2027-a'; // luôn giống VER trong index.html (máy chủ nạp từ GitHub dùng để biết có bản mới)
var SHEET = 'THU CHI GIA ĐÌNH';
var HEAD = ['ID', 'Ngày', 'Loại', 'Mục', 'Số tiền', 'Nội dung', 'Nơi mua / Người nhận', 'Chi tiết', 'Nguồn', 'Thời gian nhập', 'Tiền mặt / Ngân hàng', 'Người ghi', 'Dự án', 'Vai trò trong dự án', 'Nhóm giao dịch', 'Thuộc khoản vay'];
// vai trò của một khoản trong dự án (ghi chữ ra Sheet cho dễ đọc)
var JROLE = { von: 'Vốn gia đình bỏ vào', gop: 'Nhận vốn góp', vay: 'Vay / mượn', tra: 'Trả gốc vay', hv: 'Hoàn vốn góp', lai: 'Trả lãi / chia lời', cp: 'Chi phí dự án', dt: 'Doanh thu / lợi nhuận' };
function jrOf_(v) { var s = normVN_(v); if (s === 'tra goc hoan von') return 'tra'; for (var k in JROLE) if (s && (s === k || s === normVN_(JROLE[k]))) return k; return ''; } // tên cũ 'Trả gốc / hoàn vốn' = trả gốc vay
var NCOL = HEAD.length;
// vay nợ: Loại = Vay / Trả nợ / Cho vay / Thu nợ, Mục = Cá nhân / Ngân hàng / Vợ chồng, Nơi mua / Người nhận = tên người cho vay
// Trả lãi / Nhận lãi: tiền lãi giữa vợ chồng (Mục = Vợ chồng) – chỉ đổi ví, không tính thu chi
var NOV = { vay: 'Vay', tra: 'Trả nợ', cho: 'Cho vay', thu: 'Thu nợ', tl: 'Trả lãi', nl: 'Nhận lãi' };
function novOf_(v) { var s = normVN_(v); return /^cho vay/.test(s) ? 'cho' : /^thu no/.test(s) ? 'thu' : /^tra no|^tra vay/.test(s) ? 'tra' : /^vay/.test(s) ? 'vay' : /^tra lai$/.test(s) ? 'tl' : /^nhan lai$/.test(s) ? 'nl' : ''; }
var DEFAULT_PASS = 'admin', PASS_MIN = 6; // 'admin' chỉ còn để nhận ra máy chủ cũ chưa đổi mật khẩu
var DEF_CATS = {
  chi: ['Ăn uống', 'Cà phê – trà sữa', 'Đi chợ – siêu thị', 'Điện nước – internet', 'Xăng xe – đi lại', 'Nhà cửa – đồ dùng',
        'Con cái – học hành', 'Sức khoẻ', 'Mua sắm – quần áo', 'Hiếu hỉ – biếu tặng', 'Giải trí – du lịch',
        'Chi đầu tư / Nhà đất', 'Chi đầu tư / Dự án', 'Chi đầu tư / Chứng khoán', 'Chi đầu tư / Vàng', 'Chi đầu tư / Gửi tiết kiệm', 'Chi đầu tư / Đầu tư khác',
        'Lãi vay', 'Chi khác'],
  thu: ['Lương', 'Thưởng', 'Thu đầu tư / Lãi ngân hàng', 'Thu đầu tư / Thu từ dự án', 'Thu đầu tư / Cổ tức – chứng khoán', 'Lãi cho vay', 'Thu khác']
};
// Mục con viết "Nhóm / Mục con". Nhóm có chữ "đầu tư" được app tính riêng (không vào chi sinh hoạt).
var GEM_BASE = 'https://generativelanguage.googleapis.com/v1beta/';
var GEM_FALLBACK = ['gemini-flash-latest', 'gemini-2.5-flash', 'gemini-flash-lite-latest', 'gemini-2.5-flash-lite'];

/* ---------- Web app ---------- */
function doGet() {
  return ContentService.createTextOutput('Thu chi gia đình – máy chủ đang chạy (bản ' + VER + ').');
}

function doPost(e) {
  var out;
  try {
    var b = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    out = handle_(b);
  } catch (err) {
    out = { ok: false, error: String((err && err.message) || err) };
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

// mọi lệnh đi qua đây: lỗi bất ngờ thì ghi nhật ký lỗi rồi báo ra như cũ
function handle_(b) { try { return lenh_(b); } catch (e) { propsMoi_(); loiMay_(e, b); throw e; } }
function lenh_(b) {
  b = b || {};
  var me = whoAmI_(b.token, b.dev);
  if (!me && LOCKED_) return { ok: false, locked: true, error: 'Nhập sai mật khẩu quá nhiều lần. Thử lại sau 15 phút.' };
  if (!me) return { ok: false, auth: false, error: 'Sai mật khẩu' };
  ME_ = me;
  // chủ sổ còn mật khẩu mặc định / vừa vào bằng mã một lần: phải đổi mật khẩu xong mới xem, ghi được
  if (me === 'c' && !/^(login|logout|passChange)$/.test(b.action) && auth_().def) return { ok: false, mustChange: true, error: 'Đặt mật khẩu mới trước khi xem sổ' };
  switch (b.action) {
    case 'login': var L = { ok: true, def: me === 'c' && !!auth_().def, ver: VER, me: me, users: users_() };
      if (!devOk_(b.dev)) L.dev = devNew_(); // mã máy quen: người lạ nhập sai nhiều lần thì máy này vẫn đăng nhập được
      if (VIA_PASS_) { L.sess = sessNew_(me); L.weak = !L.def && String(b.token).trim().length < PASS_MIN; } // mật khẩu cũ ngắn → app nhắc đổi
      return L;
    case 'logout': if (isSess_(b.token)) sessEdit_(function (m) { delete m[sessKey_(b.token)]; }); return { ok: true };
    case 'passChange': var pc = passChange_(b.pass, me); if (pc.ok) { sessDrop_(me, b.token); if (!isSess_(b.token)) pc.sess = sessNew_(me); } return pc;
    case 'list': return list_(b.gen, b.nr);
    case 'add': return withLock_(function () { return add_(b.rows || []); });
    case 'update': return withLock_(function () { return update_(b.row || {}); });
    case 'updMany': return withLock_(function () { return updMany_(b.rows || []); });
    case 'del': return withLock_(function () { return del_(b.ids || (b.id ? [b.id] : []), b.rvs); });
    case 'bill': return bill_(b);
    case 'gemCfg': return { ok: false, error: 'Khoá Gemini chỉ nằm trên máy chủ' }; // bản app cũ hỏi khoá → tự chuyển sang đọc qua máy chủ
    case 'userSet': return userSet_(b, me);
    case 'photoList': return b.fresh ? photoFresh_(b.pgen) : photoList_(b.pgen);
    case 'photoUp': return phLock_(function () { return photoUp_(b); });
    case 'photoGet': return photoGet_(b.id, Math.max(50, Math.min(1600, +b.s || 900)));
    case 'photoEdit': return phLock_(function () { return photoEdit_(b); });
    case 'photoDel': return phLock_(function () { return photoDel_(b.id); });
    case 'cfgSet': return cfgSet_(b);
    case 'uiSet': return uiSet_(b.ui || {});
    case 'evSave': return withLock_(function () { return evSave_(b.ev || {}); });
    case 'evDel': return withLock_(function () { return evDel_(b.id); });
    case 'soat': return soat_();
    case 'errLog': return errLog_(b);
    case 'errList': return errList_(me);
    case 'lichDon': return withLock_(lichDon_);
    case 'calOn': return withLock_(function () { return calOn_(!!b.on); });
    default: return { ok: false, error: 'Lệnh không hợp lệ: ' + b.action };
  }
}

function withLock_(fn) {
  propsMoi_();
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  // có lỗi giữa chừng vẫn đổi "đời" dữ liệu để mọi máy đọc lại sổ
  try { if (props_().getProperty('wal')) walUndo_(); return fn(); } finally { try { bump_(); } finally { lock.releaseLock(); } }
}

/* ---------- Lưu chuỗi dài vào Thuộc tính ----------
   Google giới hạn 9 KB mỗi thuộc tính. Chuỗi ngắn lưu như cũ; dài hơn thì cắt thành khoá#0, khoá#1… và khoá = "#<số mảnh>". */
function bigGet_(k) {
  var P = props_(), v = P.getProperty(k), m = /^#(\d+)$/.exec(v || ''); if (!m) return v;
  var o = ''; for (var i = 0; i < +m[1]; i++) { var x = P.getProperty(k + '#' + i); if (x === null) return null; o += x; } return o;
}
function bigSet_(k, v) {
  var P = props_(), old = /^#(\d+)$/.exec(P.getProperty(k) || ''), n = 0; v = String(v);
  if (unescape(encodeURIComponent(v)).length > 8500) { n = Math.ceil(v.length / 2800); for (var i = 0; i < n; i++) P.setProperty(k + '#' + i, v.slice(i * 2800, (i + 1) * 2800)); P.setProperty(k, '#' + n); }
  else P.setProperty(k, v);
  if (old) for (var j = n; j < +old[1]; j++) P.deleteProperty(k + '#' + j);
}
function bigDel_(k) { var P = props_(), old = /^#(\d+)$/.exec(P.getProperty(k) || ''); P.deleteProperty(k); if (old) for (var j = 0; j < +old[1]; j++) P.deleteProperty(k + '#' + j); }

// "đời" dữ liệu: đổi mỗi lần ghi (app, hoặc sửa tay trong Sheet) → app chỉ tải lại khi có thay đổi
function gen_() { return props_().getProperty('gen') || '1'; }
function bump_() { props_().setProperty('gen', Date.now().toString(36) + Math.random().toString(36).slice(2, 6)); }
function onEdit() { try { bump_(); } catch (e) {} }

/* ---------- Mật khẩu ---------- */
// Mỗi lần đọc một Thuộc tính là một lần gọi Google. Khi app chỉ hỏi sổ (list), chụp TẤT CẢ một lần rồi đọc từ bản chụp.
// Ghi vẫn đi thẳng xuống Google. Vào khoá nào cũng bỏ bản chụp (propsMoi_) để luôn đọc – sửa – ghi trên số mới nhất.
var PS_ = null;
function props_() { return PS_ || PropertiesService.getScriptProperties(); }
function propsChup_() {
  var P = PropertiesService.getScriptProperties(), m = P.getProperties();
  PS_ = {
    getProperty: function (k) { return Object.prototype.hasOwnProperty.call(m, k) ? m[k] : null; },
    getProperties: function () { var o = {}; Object.keys(m).forEach(function (k) { o[k] = m[k]; }); return o; },
    setProperty: function (k, v) { P.setProperty(k, v); m[k] = String(v); return this; },
    deleteProperty: function (k) { P.deleteProperty(k); delete m[k]; return this; }
  };
}
function propsMoi_() { PS_ = null; }

function hash_(salt, p) {
  return Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, salt + '|' + p, Utilities.Charset.UTF_8));
}

function auth_() {
  var raw = props_().getProperty('auth');
  if (raw) { try { return JSON.parse(raw); } catch (e) {} }
  return { def: true, none: true }; // chưa có mật khẩu: không ai vào được tới khi chủ sổ lấy mã một lần (capQuyen / datLaiMatKhau)
}
// Băm nhiều vòng PBKDF2-HMAC-SHA256 (viết bằng JS vì Apps Script không có sẵn). Bản ghi cũ (SHA-256 một vòng) tự đổi khi đăng nhập đúng.
var KDF_N = 20000;
var SHA_K_ = (function () { var k = [], n = 2; function f(x) { return ((x - Math.floor(x)) * 4294967296) | 0; } while (k.length < 64) { var p = true; for (var i = 2; i * i <= n; i++) if (n % i === 0) { p = false; break; } if (p) k.push(f(Math.pow(n, 1 / 3))); n++; } return k; })();
function shaBlk_(h, w) {
  var a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], q = h[7], i, x, y, t1, t2;
  for (i = 16; i < 64; i++) { x = w[i - 15]; y = w[i - 2]; w[i] = (w[i - 16] + ((x >>> 7 | x << 25) ^ (x >>> 18 | x << 14) ^ x >>> 3) + w[i - 7] + ((y >>> 17 | y << 15) ^ (y >>> 19 | y << 13) ^ y >>> 10)) | 0; }
  for (i = 0; i < 64; i++) {
    t1 = (q + ((e >>> 6 | e << 26) ^ (e >>> 11 | e << 21) ^ (e >>> 25 | e << 7)) + (e & f ^ ~e & g) + SHA_K_[i] + w[i]) | 0;
    t2 = (((a >>> 2 | a << 30) ^ (a >>> 13 | a << 19) ^ (a >>> 22 | a << 10)) + (a & b ^ a & c ^ b & c)) | 0;
    q = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
  }
  return [(h[0] + a) | 0, (h[1] + b) | 0, (h[2] + c) | 0, (h[3] + d) | 0, (h[4] + e) | 0, (h[5] + f) | 0, (h[6] + g) | 0, (h[7] + q) | 0];
}
var SHA_H_ = [0x6a09e667, 0xbb67ae85 | 0, 0x3c6ef372, 0xa54ff53a | 0, 0x510e527f, 0x9b05688c | 0, 0x1f83d9ab, 0x5be0cd19];
function shaTail_(h, by, pre) { // băm phần còn lại (by = mảng byte), đã có pre byte phía trước
  var b = by.slice(), L = (pre + by.length) * 8; b.push(128); while (b.length % 64 !== 56) b.push(0); for (var i = 7; i >= 0; i--) b.push(i > 3 ? 0 : L >>> (i * 8) & 255);
  for (var o = 0; o < b.length; o += 64) { var w = []; for (var j = 0; j < 16; j++) w.push(b[o + j * 4] << 24 | b[o + j * 4 + 1] << 16 | b[o + j * 4 + 2] << 8 | b[o + j * 4 + 3]); h = shaBlk_(h, w); }
  return h;
}
function kdf_(salt, pass, n) {
  var by = function (s) { s = unescape(encodeURIComponent(String(s))); var o = []; for (var i = 0; i < s.length; i++) o.push(s.charCodeAt(i)); return o; };
  var k = by(pass); if (k.length > 64) k = [].concat.apply([], shaTail_(SHA_H_, k, 0).map(function (x) { return [x >>> 24, x >>> 16 & 255, x >>> 8 & 255, x & 255]; }));
  while (k.length < 64) k.push(0);
  var pad = function (v) { var w = []; for (var i = 0; i < 16; i++) w.push((k[i * 4] ^ v) << 24 | (k[i * 4 + 1] ^ v) << 16 | (k[i * 4 + 2] ^ v) << 8 | (k[i * 4 + 3] ^ v)); return shaBlk_(SHA_H_, w); };
  var I = pad(0x36), O = pad(0x5c), fin = function (st, h) { return shaBlk_(st, [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 0x80000000 | 0, 0, 0, 0, 0, 0, 0, 768]); };
  var u = fin(O, shaTail_(I, by(salt).concat([0, 0, 0, 1]), 64)), r = u.slice();
  for (var c = 1; c < n; c++) { u = fin(O, fin(I, u)); for (var q = 0; q < 8; q++) r[q] ^= u[q]; }
  return r.map(function (x) { return ('0000000' + (x >>> 0).toString(16)).slice(-8); }).join('');
}
function passRec_(p, def) { var salt = Utilities.getUuid(); return { salt: salt, k: KDF_N, hash: kdf_(salt, p, KDF_N), def: !!def }; }
function passHit_(a, p) { return !!a && !!a.hash && (a.k ? kdf_(a.salt, p, a.k) : hash_(a.salt, p)) === a.hash; }

function checkPass_(t) { return !!whoAmI_(t); }

/* Hai người dùng: 'c' chồng (mật khẩu 'auth', chủ sổ), 'v' vợ (mật khẩu 'auth2', chồng đặt lần đầu). Tên hiển thị đổi được. */
var ME_ = 'c';
function auth2_() { var raw = props_().getProperty('auth2'); if (raw) { try { return JSON.parse(raw); } catch (e) {} } return null; }
// Đăng nhập bằng mật khẩu một lần → máy nhận MÃ PHIÊN ngẫu nhiên ('s1.' + 64 ký tự), từ đó chỉ gửi mã phiên.
// Máy không còn giữ mật khẩu; đăng xuất / đổi mật khẩu là mã phiên hết hiệu lực.
// Chống dò mật khẩu: sai 5 lần liền → mọi lần nhập mật khẩu bị từ chối 15 phút (máy đã đăng nhập vẫn dùng bình thường).
var SESS_IDLE = 60 * 864e5, SESS_ABS = 180 * 864e5; // phiên hết hạn khi không dùng 60 ngày, hoặc sau 180 ngày kể từ lúc đăng nhập
var SESS_MAX = 60, LF_MAX = 5, LF_TTL = 900, DEV_MAX = 30, LOCKED_ = false, VIA_PASS_ = false;
function isSess_(t) { return /^s1\.[0-9a-f]{64}$/.test(String(t || '')); }
function sessAll_() { try { return JSON.parse(props_().getProperty('sess') || '{}') || {}; } catch (e) { return {}; } }
function sessKey_(t) { return hash_('sess', String(t)); }
function sessEdit_(fn) {
  var lock = LockService.getScriptLock(); lock.waitLock(10000);
  try { var m = sessAll_(), r = fn(m), ks = Object.keys(m); if (ks.length > SESS_MAX) ks.sort(function (a, b) { return m[a].t - m[b].t; }).slice(0, ks.length - SESS_MAX).forEach(function (k) { delete m[k]; }); props_().setProperty('sess', JSON.stringify(m)); return r; }
  finally { lock.releaseLock(); }
}
function sessNew_(u) {
  var t = 's1.' + (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '').toLowerCase();
  sessEdit_(function (m) { var now = Date.now(); Object.keys(m).forEach(function (k) { if (sessOld_(m[k], now)) delete m[k]; }); m[sessKey_(t)] = { u: u, t: now, c: now }; });
  return t;
}
function sessOld_(s, now) { return now - s.t > SESS_IDLE || now - (s.c || s.t) > SESS_ABS; }
// bỏ các phiên của một người (keep = mã phiên được giữ lại)
function sessDrop_(u, keep) { var kk = keep && isSess_(keep) ? sessKey_(keep) : ''; sessEdit_(function (m) { Object.keys(m).forEach(function (k) { if (m[k].u === u && k !== kk) delete m[k]; }); }); }
// Bộ đếm nhập sai nằm trong Thuộc tính 'lf' = { khoá: [số lần, lúc] }: 'g' dùng chung cho máy lạ, mỗi máy quen một khoá riêng.
// Mỗi lần thử được TÍNH TRƯỚC, trong khoá, rồi mới so mật khẩu → gửi nhiều lần cùng lúc cũng chỉ được LF_MAX lần.
function lfAll_() { var m = {}, now = Date.now(); try { m = JSON.parse(props_().getProperty('lf') || '{}') || {}; } catch (e) {} Object.keys(m).forEach(function (k) { if (!m[k] || now - m[k][1] > LF_TTL * 1000) delete m[k]; }); return m; }
function lfTake_(k) { // false = đã hết lượt
  if ((lfAll_()[k] || [0])[0] >= LF_MAX) return false;
  var lock = LockService.getScriptLock(); lock.waitLock(10000);
  try { var m = lfAll_(), n = (m[k] || [0])[0]; if (n >= LF_MAX) return false; m[k] = [n + 1, Date.now()]; props_().setProperty('lf', JSON.stringify(m)); return true; } finally { lock.releaseLock(); }
}
function lfClear_(k) { var lock = LockService.getScriptLock(); lock.waitLock(10000); try { var m = lfAll_(); if (k) delete m[k]; if (k && Object.keys(m).length) props_().setProperty('lf', JSON.stringify(m)); else props_().deleteProperty('lf'); } finally { lock.releaseLock(); } }
// Máy quen: máy từng đăng nhập đúng được giữ một mã riêng (chỉ lưu dạng băm). Mã này KHÔNG mở được sổ, chỉ để đếm lần sai riêng cho máy.
function devAll_() { try { return JSON.parse(props_().getProperty('devs') || '[]') || []; } catch (e) { return []; } }
function devKey_(d) { return hash_('dev', String(d)).slice(0, 24); }
function devOk_(d) { return /^d1\.[0-9a-f]{32}$/.test(String(d || '')) && devAll_().indexOf(devKey_(d)) >= 0; }
function devNew_() { var d = 'd1.' + Utilities.getUuid().replace(/-/g, '').toLowerCase(), lock = LockService.getScriptLock(); lock.waitLock(10000); try { props_().setProperty('devs', JSON.stringify(devAll_().concat([devKey_(d)]).slice(-DEV_MAX))); } finally { lock.releaseLock(); } return d; }
function whoAmI_(t, dev) {
  LOCKED_ = false; VIA_PASS_ = false;
  if (!t) return '';
  if (isSess_(t)) { 
    var sk = sessKey_(t), s = sessAll_()[sk], now = Date.now(); if (!s || sessOld_(s, now)) return '';
    if (now - s.t > 864e5) { try { sessEdit_(function (m) { if (m[sk]) { m[sk].c = m[sk].c || m[sk].t; m[sk].t = now; } }); } catch (e) {} } // còn dùng → gia hạn, mỗi ngày ghi một lần
    return s.u === 'v' && !auth2_() ? '' : s.u;
  } // mã phiên: không đếm lần sai (không đoán được)
  var lk = devOk_(dev) ? devKey_(dev) : 'g'; if (!lfTake_(lk)) { LOCKED_ = true; return ''; }
  t = String(t).trim(); // mật khẩu luôn lưu dạng đã bỏ dấu cách hai đầu
  var a = auth_(), who = '';
  if (!(a.exp && Date.now() > a.exp) && passHit_(a, String(t))) {
    who = 'c';
    if (a.exp) props_().setProperty('auth', JSON.stringify({ salt: '', hash: '', def: true })); // mã một lần: dùng xong là bỏ
    else if (!a.k && !a.def) props_().setProperty('auth', JSON.stringify(passRec_(String(t), false)));
  } else { var v = auth2_(); if (passHit_(v, String(t))) { who = 'v'; if (!v.k) props_().setProperty('auth2', JSON.stringify(passRec_(String(t), false))); } }
  if (who) { VIA_PASS_ = true; lfClear_(lk); }
  return who;
}
function users_() {
  var u = { c: 'Chồng', v: 'Vợ' };
  try { var x = JSON.parse(props_().getProperty('users') || '{}'); if (x.c) u.c = x.c; if (x.v) u.v = x.v; } catch (e) {}
  u.vOn = !!auth2_(); u.all = editAll_();
  return u;
}
function passOk_(p, who) {
  p = String(p || '').trim();
  if (p.length < PASS_MIN) return 'Mật khẩu cần ít nhất ' + PASS_MIN + ' ký tự';
  if (p === DEFAULT_PASS) return 'Không dùng mật khẩu "admin"';
  var other = who === 'c' ? auth2_() : auth_();
  if (passHit_(other, p)) return 'Mật khẩu này trùng với của người kia, chọn mật khẩu khác';
  return '';
}
function passSet_(p, who) {
  props_().setProperty(who === 'v' ? 'auth2' : 'auth', JSON.stringify(passRec_(String(p).trim(), false)));
}
function passChange_(p, me) {
  var e = passOk_(p, me || 'c'); if (e) return { ok: false, error: e };
  passSet_(p, me || 'c');
  return { ok: true };
}
// đổi tên hai người; chồng (chủ sổ) đặt / đổi / tắt mật khẩu của vợ
function userSet_(b, me) {
  var P = props_(), u = users_(), res = { ok: true };
  if (b.names) {
    var n = { c: String(b.names.c || '').trim().slice(0, 20) || 'Chồng', v: String(b.names.v || '').trim().slice(0, 20) || 'Vợ' };
    P.setProperty('users', JSON.stringify(n));
  }
  if (b.editAll !== undefined) {
    if (me !== 'c') return { ok: false, error: 'Chỉ chủ sổ mới đổi được quyền sửa chung' };
    P.setProperty('editAll', b.editAll ? '1' : '0');
  }
  if (b.vPass !== undefined) {
    if (me !== 'c') return { ok: false, error: 'Chỉ chủ sổ mới đặt được mật khẩu cho người kia' };
    if (b.vPass === '') P.deleteProperty('auth2');
    else { var e = passOk_(b.vPass, 'v'); if (e) return { ok: false, error: e }; passSet_(b.vPass, 'v'); }
    sessDrop_('v'); // đổi / tắt mật khẩu vợ → các máy của vợ phải đăng nhập lại
  }
  bump_();
  res.users = users_();
  return res;
}

/* ---------- Cài đặt ---------- */
function cats_() {
  var P = props_(), raw = bigGet_('cats');
  if (raw) {
    try {
      var c = JSON.parse(raw);
      if (c && c.chi && c.chi.length) {
        if (!P.getProperty('catsV2')) { // lần đầu có nhóm đầu tư: thêm vào danh mục anh đã sửa
          var add = function (list, def) {
            if (list.some(function (x) { return /đầu tư/i.test(x); })) return list;
            var inv = def.filter(function (x) { return / \/ /.test(x); });
            return list.slice(0, -1).concat(inv, list.slice(-1));
          };
          c = { chi: add(c.chi, DEF_CATS.chi), thu: add(c.thu, DEF_CATS.thu) };
          bigSet_('cats', JSON.stringify(c)); P.setProperty('catsV2', '1');
        }
        if (!P.getProperty('catsV3')) { // thêm mục Cà phê – trà sữa ngay sau Ăn uống
          if (!c.chi.some(function (x) { return /ca phe|cafe|coffee|tra sua/.test(normVN_(x)); })) {
            var ai = -1; c.chi.forEach(function (x, i) { if (ai < 0 && /an uong/.test(normVN_(x))) ai = i; });
            c.chi.splice(ai + 1, 0, 'Cà phê – trà sữa');
            bigSet_('cats', JSON.stringify(c));
          }
          P.setProperty('catsV3', '1');
        }
        if (!P.getProperty('catsV4')) { // sổ vay nợ: tiền lãi ghi vào mục "Lãi vay" (chi) / "Lãi cho vay" (thu)
          var ins = function (list, name, re) { if (list.some(function (x) { return re.test(normVN_(x)); })) return; var k = list.length && /khac/.test(normVN_(list[list.length - 1])) ? list.length - 1 : list.length; list.splice(k, 0, name); };
          ins(c.chi, 'Lãi vay', /lai vay/); ins(c.thu, 'Lãi cho vay', /lai cho vay/);
          bigSet_('cats', JSON.stringify(c)); P.setProperty('catsV4', '1');
        }
        return c;
      }
    } catch (e) {}
  }
  return DEF_CATS;
}

var CAT_MAX = 80, CAT_LEN = 60; // tối đa mỗi loại; vượt thì báo lỗi, không tự cắt
function cleanList_(a, last) {
  var seen = {}, out = [];
  (a || []).forEach(function (s) {
    s = String(s || '').replace(/\s+/g, ' ').replace(/\s*\/\s*/g, ' / ').trim().slice(0, CAT_LEN);
    if (s && !seen[s.toLowerCase()]) { seen[s.toLowerCase()] = 1; out.push(s); }
  });
  if (out.map(function (x) { return x.toLowerCase(); }).indexOf(last.toLowerCase()) < 0) out.push(last);
  return out;
}

// ngân sách riêng từng người (chồng 'budget', vợ 'budget_v')
function budKey_() { return ME_ === 'v' ? 'budget_v' : 'budget'; }
// số dư gốc của 2 ví (tiền mặt / ngân hàng), riêng từng người; số dư hiện tại = gốc + thu − chi ± chuyển (app tính)
function projects_() { try { return JSON.parse(props_().getProperty('projects') || '[]') || []; } catch (e) { return []; } }
function balKey_() { return ME_ === 'v' ? 'bal_v' : 'bal'; }
function bal_() { try { var b = JSON.parse(props_().getProperty(balKey_()) || 'null'); if (b) return b; } catch (e) {} return null; }
function budget_() {
  try { var b = JSON.parse(bigGet_(budKey_()) || 'null'); if (b) return b; } catch (e) {}
  return { total: 0, cats: {} };
}

// Lựa chọn trên máy của từng người (giao diện, chế độ đọc bill, nhắc đã cất, đề xuất đã bỏ qua…) – đồng bộ giữa các máy.
// Mỗi mục một Thuộc tính 'ui_<người>_<mục>' (≤ 8 KB). Không đổi gen: máy khác nhận ở lần hỏi kế tiếp (list trả ui cả khi sổ không đổi).
var UI_KEYS = ['rev', 'mode', 'multi', 'fixno']; // giao diện, ảnh, ví mặc định, nhắc đã cất: mỗi máy tự chọn, không đồng bộ
function ui_() {
  var all = props_().getProperties(), pre = 'ui_' + ME_ + '_', o = {};
  Object.keys(all).forEach(function (k) { if (k.indexOf(pre) === 0 && UI_KEYS.indexOf(k.slice(pre.length)) >= 0) o[k.slice(pre.length)] = all[k]; });
  return o;
}
function uiSet_(ui) {
  var P = props_(), n = 0;
  Object.keys(ui).forEach(function (k) {
    if (UI_KEYS.indexOf(k) < 0) return;
    var v = ui[k], key = 'ui_' + ME_ + '_' + k;
    if (v === null || v === undefined) P.deleteProperty(key); else if (String(v).length <= 8000) P.setProperty(key, String(v)); else return;
    n++;
  });
  return { ok: true, n: n };
}
function dupNo_() { try { return JSON.parse(bigGet_('dupno') || '[]') || []; } catch (e) { return []; } }
function cfgSet_(b) {
  if (b.key !== undefined && !String(b.key || '').trim() && ME_ !== 'c') return { ok: false, error: 'Chỉ chủ sổ mới xoá được khoá đọc bill' };
  var ml = null, k = b.key === undefined ? '' : String(b.key || '').replace(/\s+/g, '');
  if (k) { ml = modelsFetch_(k); if (!ml.ok) return { ok: false, error: ml.error }; } // hỏi Google trước khi giữ khoá
  return withLock_(function () { return cfgPut_(b, k, ml); }); // ghi xong mới đổi "đời" dữ liệu (withLock_) → máy khác không giữ cài đặt cũ
}
// đổi tên nhóm mục → ngân sách của cả hai người đi theo tên mới
function budRen_(ren) {
  ['budget', 'budget_v'].forEach(function (key) {
    var u = null; try { u = JSON.parse(bigGet_(key) || 'null'); } catch (e) {} if (!u || !u.cats) return;
    var c = {}, ch = false; Object.keys(u.cats).forEach(function (g) { var to = ren[g] ? String(ren[g]).trim().slice(0, CAT_LEN) : g; if (to !== g) ch = true; c[to] = (c[to] || 0) + u.cats[g]; });
    if (ch) { u.cats = c; bigSet_(key, JSON.stringify(u)); }
  });
}
function cfgPut_(b, k, m) {
  // số dư gốc tính từ sổ trên máy → sổ đã đổi từ lúc đó thì không nhận, kẻo số dư lệch
  if (b.bal && b.gen && b.gen !== gen_()) return { ok: false, stale: true, error: 'Sổ vừa có thay đổi từ máy khác. App đang tải lại, đợi vài giây rồi bấm Lưu lần nữa.' };
  var P = props_(), res = { ok: true };
  if (b.cats) { // kiểm tra trước, không lưu dở dang
    var c = { chi: cleanList_(b.cats.chi, 'Chi khác'), thu: cleanList_(b.cats.thu, 'Thu khác') };
    if (Math.max(c.chi.length, c.thu.length) > CAT_MAX) return { ok: false, error: 'Tối đa ' + CAT_MAX + ' mục mỗi loại (tính cả mục con). Bớt mục rồi lưu lại, chưa thay đổi gì.' };
  }
  // các cặp khoản người dùng đã xác nhận "không phải trùng" (Cài đặt → Check sổ → Kiểm tra khoản trùng): 'idA|idB', tối đa 1500 cặp
  if (b.dupNo) { var dn = dupNo_(); b.dupNo.forEach(function (k) { k = String(k || '').slice(0, 60); if (/^[^|]+\|[^|]+$/.test(k) && dn.indexOf(k) < 0) dn.push(k); }); bigSet_('dupno', JSON.stringify(dn.slice(-1500))); res.dupNo = dn.slice(-1500); }
  if (b.projects) { var pl = []; b.projects.forEach(function (n) { n = String(n || '').trim().slice(0, 60); if (n && pl.indexOf(n) < 0) pl.push(n); }); P.setProperty('projects', JSON.stringify(pl)); res.projects = pl; }
  if (b.bal) { var sg = function (v) { return Math.abs(numOf_(v)) * (/^\s*-/.test(String(v)) ? -1 : 1); }, bl = { tm: sg(b.bal.tm), nh: sg(b.bal.nh) }; /* số dư gốc có thể âm */ P.setProperty(balKey_(), JSON.stringify(bl)); res.bal = bl; }
  if (b.budget) {
    var cl = { total: Math.max(0, numOf_(b.budget.total)), cats: {} };
    Object.keys(b.budget.cats || {}).slice(0, CAT_MAX).forEach(function (k) {
      var v = Math.max(0, numOf_(b.budget.cats[k])); if (v) cl.cats[String(k).slice(0, CAT_LEN)] = v;
    });
    bigSet_(budKey_(), JSON.stringify(cl));
    res.budget = cl;
  }
  if (b.cats) {
    bigSet_('cats', JSON.stringify(c));
    res.cats = c;
    if (b.ren) { budRen_(b.ren); res.budget = budget_(); }
  }
  if (b.model !== undefined) P.setProperty('gemModel', String(b.model || '').trim());
  if (b.key !== undefined) {
    if (!k) { P.deleteProperty('gemKey'); P.deleteProperty('gemModels'); res.hasKey = false; return res; }
    P.setProperty('gemKey', k);
    P.setProperty('gemModels', JSON.stringify({ t: Date.now(), list: m.list }));
    res.hasKey = true;
    res.model = m.list[0] || '';
  }
  return res;
}

/* ---------- Âm lịch (dùng chung với app; sửa trong lunar.js) ---------- */
/*LUNAR*//* Âm lịch Việt Nam – thuật toán Hồ Ngọc Đức (múi giờ +7) */
var AL = (function () {
  var PI = Math.PI, TZ = 7;
  function INT(d) { return Math.floor(d); }
  function jdFromDate(dd, mm, yy) {
    var a = INT((14 - mm) / 12), y = yy + 4800 - a, m = mm + 12 * a - 3;
    var jd = dd + INT((153 * m + 2) / 5) + 365 * y + INT(y / 4) - INT(y / 100) + INT(y / 400) - 32045;
    if (jd < 2299161) jd = dd + INT((153 * m + 2) / 5) + 365 * y + INT(y / 4) - 32083;
    return jd;
  }
  function jdToDate(jd) {
    var a, b, c;
    if (jd > 2299160) { a = jd + 32044; b = INT((4 * a + 3) / 146097); c = a - INT((b * 146097) / 4); }
    else { b = 0; c = jd + 32082; }
    var d = INT((4 * c + 3) / 1461), e = c - INT((1461 * d) / 4), m = INT((5 * e + 2) / 153);
    return [e - INT((153 * m + 2) / 5) + 1, m + 3 - 12 * INT(m / 10), b * 100 + d - 4800 + INT(m / 10)];
  }
  function NewMoon(k) {
    var T = k / 1236.85, T2 = T * T, T3 = T2 * T, dr = PI / 180;
    var Jd1 = 2415020.75933 + 29.53058868 * k + 0.0001178 * T2 - 0.000000155 * T3;
    Jd1 = Jd1 + 0.00033 * Math.sin((166.56 + 132.87 * T - 0.009173 * T2) * dr);
    var M = 359.2242 + 29.10535608 * k - 0.0000333 * T2 - 0.00000347 * T3;
    var Mpr = 306.0253 + 385.81691806 * k + 0.0107306 * T2 + 0.00001236 * T3;
    var F = 21.2964 + 390.67050646 * k - 0.0016528 * T2 - 0.00000239 * T3;
    var C1 = (0.1734 - 0.000393 * T) * Math.sin(M * dr) + 0.0021 * Math.sin(2 * dr * M);
    C1 = C1 - 0.4068 * Math.sin(Mpr * dr) + 0.0161 * Math.sin(dr * 2 * Mpr);
    C1 = C1 - 0.0004 * Math.sin(dr * 3 * Mpr);
    C1 = C1 + 0.0104 * Math.sin(dr * 2 * F) - 0.0051 * Math.sin(dr * (M + Mpr));
    C1 = C1 - 0.0074 * Math.sin(dr * (M - Mpr)) + 0.0004 * Math.sin(dr * (2 * F + M));
    C1 = C1 - 0.0004 * Math.sin(dr * (2 * F - M)) - 0.0006 * Math.sin(dr * (2 * F + Mpr));
    C1 = C1 + 0.0010 * Math.sin(dr * (2 * F - Mpr)) + 0.0005 * Math.sin(dr * (2 * Mpr + M));
    var deltat = T < -11 ? 0.001 + 0.000839 * T + 0.0002261 * T2 - 0.00000845 * T3 - 0.000000081 * T * T3 : -0.000278 + 0.000265 * T + 0.000262 * T2;
    return Jd1 + C1 - deltat;
  }
  function SunLongitude(jdn) {
    var T = (jdn - 2451545.0) / 36525, T2 = T * T, dr = PI / 180;
    var M = 357.52910 + 35999.05030 * T - 0.0001559 * T2 - 0.00000048 * T * T2;
    var L0 = 280.46645 + 36000.76983 * T + 0.0003032 * T2;
    var DL = (1.914600 - 0.004817 * T - 0.000014 * T2) * Math.sin(dr * M);
    DL = DL + (0.019993 - 0.000101 * T) * Math.sin(dr * 2 * M) + 0.000290 * Math.sin(dr * 3 * M);
    var L = (L0 + DL) * dr;
    return L - PI * 2 * INT(L / (PI * 2));
  }
  function sunLong6(dn) { return INT(SunLongitude(dn - 0.5 - TZ / 24) / PI * 6); }
  function newMoonDay(k) { return INT(NewMoon(k) + 0.5 + TZ / 24); }
  function month11(yy) {
    var k = INT((jdFromDate(31, 12, yy) - 2415021) / 29.530588853), nm = newMoonDay(k);
    return sunLong6(nm) >= 9 ? newMoonDay(k - 1) : nm;
  }
  function leapOffset(a11) {
    var k = INT((a11 - 2415021.076998695) / 29.530588853 + 0.5), last, i = 1, arc = sunLong6(newMoonDay(k + i));
    do { last = arc; i++; arc = sunLong6(newMoonDay(k + i)); } while (arc !== last && i < 14);
    return i - 1;
  }
  // dương → âm: [ngày, tháng, năm, nhuận]
  function s2l(dd, mm, yy) {
    var dn = jdFromDate(dd, mm, yy), k = INT((dn - 2415021.076998695) / 29.530588853);
    var ms = newMoonDay(k + 1); if (ms > dn) ms = newMoonDay(k);
    var a11 = month11(yy), b11 = a11, ly;
    if (a11 >= ms) { ly = yy; a11 = month11(yy - 1); } else { ly = yy + 1; b11 = month11(yy + 1); }
    var ld = dn - ms + 1, diff = INT((ms - a11) / 29), leap = 0, lm = diff + 11;
    if (b11 - a11 > 365) { var lo = leapOffset(a11); if (diff >= lo) { lm = diff + 10; if (diff === lo) leap = 1; } }
    if (lm > 12) lm -= 12;
    if (lm >= 11 && diff < 4) ly -= 1;
    return [ld, lm, ly, leap];
  }
  // âm → dương: [ngày, tháng, năm] (0 nếu không có)
  function l2s(ld, lm, ly, leap) {
    var a11, b11;
    if (lm < 11) { a11 = month11(ly - 1); b11 = month11(ly); } else { a11 = month11(ly); b11 = month11(ly + 1); }
    var k = INT(0.5 + (a11 - 2415021.076998695) / 29.530588853), off = lm - 11;
    if (off < 0) off += 12;
    if (b11 - a11 > 365) {
      var lo = leapOffset(a11), lmn = lo - 2; if (lmn < 0) lmn += 12;
      if (leap && lm !== lmn) return [0, 0, 0];
      if (leap || off >= lo) off += 1;
    }
    return jdToDate(newMoonDay(k + off) + ld - 1);
  }
  var CAN = ['Giáp', 'Ất', 'Bính', 'Đinh', 'Mậu', 'Kỷ', 'Canh', 'Tân', 'Nhâm', 'Quý'];
  var CHI = ['Tý', 'Sửu', 'Dần', 'Mão', 'Thìn', 'Tỵ', 'Ngọ', 'Mùi', 'Thân', 'Dậu', 'Tuất', 'Hợi'];
  var TK = ['Xuân phân', 'Thanh minh', 'Cốc vũ', 'Lập hạ', 'Tiểu mãn', 'Mang chủng', 'Hạ chí', 'Tiểu thử', 'Đại thử', 'Lập thu', 'Xử thử', 'Bạch lộ',
    'Thu phân', 'Hàn lộ', 'Sương giáng', 'Lập đông', 'Tiểu tuyết', 'Đại tuyết', 'Đông chí', 'Tiểu hàn', 'Đại hàn', 'Lập xuân', 'Vũ thủy', 'Kinh trập'];
  var GIO_HD = ['110100101100', '001101001011', '110011010010', '101100110100', '001011001101', '010010110011'];
  function info(dd, mm, yy) {
    var l = s2l(dd, mm, yy), jd = jdFromDate(dd, mm, yy), dc = (jd + 1) % 12, hd = [];
    var g = GIO_HD[dc % 6];
    for (var i = 0; i < 12; i++) if (g.charAt(i) === '1') hd.push(CHI[i] + ' (' + ((i * 2 + 23) % 24) + '–' + ((i * 2 + 1) % 24) + 'h)');
    return {
      d: l[0], m: l[1], y: l[2], leap: l[3],
      canChiNgay: CAN[(jd + 9) % 10] + ' ' + CHI[dc],
      canChiThang: CAN[(l[2] * 12 + l[1] + 3) % 10] + ' ' + CHI[(l[1] + 1) % 12],
      canChiNam: CAN[(l[2] + 6) % 10] + ' ' + CHI[(l[2] + 8) % 12],
      tietKhi: TK[INT(SunLongitude(jd - 0.5 - TZ / 24 + 1) / PI * 12)],
      gioHD: hd
    };
  }
  function yearName(ly) { return CAN[(ly + 6) % 10] + ' ' + CHI[(ly + 8) % 12]; }
  return { s2l: s2l, l2s: l2s, info: info, yearName: yearName, jd: jdFromDate };
})();
/*END LUNAR*/

/* ---------- Nhắc ngày giỗ trên điện thoại qua Google Calendar ---------- */
var CAL_NAME = 'Ngày & sự kiện – Thu chi gia đình', CAL_YEARS = 5;
function pad2_(n) { return (n < 10 ? '0' : '') + n; }
function evCal_() {
  var P = props_(), id = P.getProperty('calId'), cal = null;
  if (id) { try { cal = CalendarApp.getCalendarById(id); } catch (e) {} }
  if (cal) { try { if (cal.getName() !== CAL_NAME) cal.setName(CAL_NAME); } catch (e) {} }
  if (!cal) {
    cal = CalendarApp.createCalendar(CAL_NAME, { color: CalendarApp.Color.RED, timeZone: 'Asia/Ho_Chi_Minh' });
    P.setProperty('calId', cal.getId());
  }
  return cal;
}
// ngày dương của sự kiện trong năm yr (năm âm nếu theo âm lịch); tháng thiếu không có ngày 30 → 29
function evOccIn_(ev, yr) {
  if (ev.cal === 'duong') {
    var dmax = new Date(Date.UTC(yr, ev.m, 0)).getUTCDate();
    return yr + '-' + pad2_(ev.m) + '-' + pad2_(Math.min(ev.d, dmax));
  }
  var s = AL.l2s(ev.d, ev.m, yr, 0); if (!s[0]) return '';
  if (ev.d === 30) { var b = AL.s2l(s[0], s[1], s[2]); if (b[0] !== 30 || b[1] !== ev.m) s = AL.l2s(29, ev.m, yr, 0); }
  return s[2] + '-' + pad2_(s[1]) + '-' + pad2_(s[0]);
}
function evOccs_(ev, n) {
  var t = Utilities.formatDate(new Date(), 'Asia/Ho_Chi_Minh', 'yyyy-MM-dd'), p = t.split('-');
  var base = ev.cal === 'duong' ? +p[0] : AL.s2l(+p[2], +p[1], +p[0])[2], out = [];
  for (var k = -1; out.length < n && k < n + 2; k++) { var iso = evOccIn_(ev, base + k); if (iso && iso >= t) out.push({ iso: iso, yr: base + k }); }
  return out;
}
function evTitle_(ev, yr) {
  var nth = ev.y && yr > ev.y ? (ev.k === 'gio' ? '' : ev.k === 'sn' ? ' (' + (yr - ev.y) + ' tuổi)' : '') : '';
  return ev.n + nth;
}
// Xoá một sự kiện lịch: true = chắc chắn không còn; false = Google đang lỗi, phải giữ ID để thử lại.
function calDel_(cal, id) { try { var e = cal.getEventById(id); if (e) e.deleteEvent(); return true; } catch (er) { return false; } }
// Danh sách ID chờ xoá (evGone): [{i: id, k: số lần đã thử}]
var CD_BAD_ = false, GONE_TRY = 10;
function goneGet_() { try { return JSON.parse(bigGet_('evGone') || '[]') || []; } catch (e) { return []; } }
function goneAdd_(ids) { var g = goneGet_(), h = {}; g.forEach(function (x) { h[x.i] = 1; }); ids.forEach(function (i) { if (!h[i]) g.push({ i: i, k: 0 }); }); bigSet_('evGone', JSON.stringify(g)); }
// Xoá nốt các nhắc còn nợ + nhắc của sự kiện đã xoá khỏi app. Trả true nếu nên thử lại sớm (sau 10 lần chỉ còn thử mỗi ngày một lần).
function goneRun_() {
  var map = {}; try { map = JSON.parse(bigGet_('evCal') || '{}'); } catch (e) {}
  var has = {}, on = props_().getProperty('calOn') === '1', ch = false; events_().forEach(function (e) { has[e.id] = 1; });
  Object.keys(map).forEach(function (k) { if (on && has[k]) return; goneAdd_(map[k].map(function (x) { return x.i || x; })); delete map[k]; ch = true; });
  if (ch) bigSet_('evCal', JSON.stringify(map));
  var g = goneGet_(); if (!g.length) return false;
  var cal = null; try { cal = evCal_(); } catch (e) {}
  var dem = 0; g = g.filter(function (x) { if (dem >= 12) return true; dem++; if (cal && calDel_(cal, x.i)) return false; x.k++; return true; }); // mỗi lượt tối đa 12 nhắc để không giữ khoá lâu
  g.sort(function (a, b) { return a.k - b.k; }); bigSet_('evGone', JSON.stringify(g)); // nhắc xoá mãi không được xuống cuối, không chặn nhắc khác
  return g.some(function (x) { return x.k < GONE_TRY; });
}
// tạo lại các lần nhắc của 1 sự kiện; trả '' hoặc lỗi
function calSync_(ev, del, cdBudget) {
  var P = props_();
  try {
    var map = {}; try { map = JSON.parse(bigGet_('evCal') || '{}'); } catch (e) {}
    if (!map[ev.id] && (del || P.getProperty('calOn') !== '1')) return '';
    var cal = evCal_();
    var bad = (map[ev.id] || []).map(function (x) { return x.i || x; }).filter(function (i) { return !calDel_(cal, i); }); // chưa xoá được → giữ ID để xoá lại
    if (bad.length) { goneAdd_(bad); CD_BAD_ = true; }
    var ids = [];
    if (!del && P.getProperty('calOn') === '1') evOccs_(ev, CAL_YEARS).forEach(function (o) { ids.push(calMake_(cal, ev, o)); });
    if (ids.length) map[ev.id] = ids; else delete map[ev.id];
    bigSet_('evCal', JSON.stringify(map));
    CD_MORE_ = !!CD_BAD_; CD_BAD_ = false; cdGop_(cdBudget);
    if (CD_MORE_) { try { cdHen_(); } catch (er) {} }
    return '';
  } catch (e) {
    return /permission|quyền|authoriz/i.test(e.message) ? 'Máy chủ chưa có quyền Google Calendar – mở Apps Script, chạy hàm capQuyen một lần' : e.message;
  }
}
function calMake_(cal, ev, o) {
  var p = o.iso.split('-'), st = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2], 1, 0)); // 8:00 giờ VN
  var desc = (ev.cal === 'am' ? 'Ngày ' + ev.d + '/' + ev.m + ' âm lịch. ' : '') + (ev.note || '') + '\n(Tạo từ app Thu chi gia đình)';
  var e = cal.createEvent(evTitle_(ev, o.yr), st, new Date(st.getTime() + 36e5), { description: desc });
  e.removeAllReminders();
  e.addPopupReminder(0);                                       // 8:00 sáng ngày giỗ
  if (ev.r > 0) e.addPopupReminder(Math.min(ev.r, 28) * 1440); // trước N ngày, 8:00
  return { i: e.getId(), d: o.iso };
}

// Đếm ngược mỗi ngày: mỗi sáng 8:00 một thông báo "Còn N ngày đến …" (giữ sẵn 30 ngày tới, máy chủ tự thêm mỗi ngày)
var CD_DAYS = 14; // giữ sẵn 2 tuần thông báo; hẹn giờ hằng ngày thêm ngày mới
function cdName_(ev, o) { return ev.cal === 'am' && ev.d === 1 && ev.m === 1 && /^tết/i.test(ev.n) ? 'Tết ' + AL.yearName(o.yr) : ev.n; }
// MỖI NGÀY CHỈ MỘT thông báo đếm ngược, gộp mọi ngày đang bật ("37 ngày nữa Tết ông Táo · 44 ngày nữa Tết Đinh Mùi").
// Trước đây mỗi ngày bật đếm ngược một thông báo riêng → 8:00 sáng báo liền mấy cái. Danh sách theo dõi nằm ở evCd['_gop'];
// các khoá khác trong evCd là thông báo riêng của bản cũ → xoá dần.
// budget: số lần thêm/xoá sự kiện lịch tối đa trong lần gọi này (mỗi lần ~0,5–1 giây). Lưu từ app chỉ làm vài ngày đầu
// để trả lời nhanh; phần còn lại máy chủ làm tiếp sau 1 phút. CD_MORE_ = còn việc chưa làm.
var CD_MORE_ = false, CD_HET_ = false, CD_LOI_ = false; // HET = hết lượt của lần gọi này; LOI = Google Calendar đang lỗi
function cdMuon_(tu, den) { // nội dung cần có cho từng ngày: { 'yyyy-mm-dd': { t: tiêu đề, w: ngày đích, m: mô tả } }
  var seen = {}, L = events_().filter(function (e) { return e.cd; }).map(function (e) { var o = evOccs_(e, 1)[0]; return o && { iso: o.iso, n: cdName_(e, o) }; }).filter(function (x) { var k = x && x.iso + '|' + normVN_(x.n); if (!x || seen[k]) return false; return (seen[k] = 1); });
  L.sort(function (a, b) { return a.iso < b.iso ? -1 : a.iso > b.iso ? 1 : 0; });
  var out = {}; for (var d = tu; d <= den; d = addDaysIso_(d, 1)) {
    var N = L.filter(function (x) { return d < x.iso; }); if (!N.length) continue; // đúng ngày đích đã có nhắc chính
    out[d] = { t: N.length === 1 ? isoDiff_(d, N[0].iso) + ' ngày nữa · ' + N[0].n : N.map(function (x) { return isoDiff_(d, x.iso) + ' ngày nữa ' + x.n; }).join(' · ').slice(0, 250),
      w: N.length === 1 ? cdWhen_(N[0].iso) : N.map(function (x) { return x.n + ': ' + x.iso.split('-').reverse().join('/'); }).join('; ').slice(0, 250),
      m: N.map(function (x) { return x.n + ' – ' + cdWhen_(x.iso); }).join('\n') + '\nMỗi ngày qua số ngày giảm 1. (Đếm ngược từ app Thu chi gia đình)' };
  }
  return out;
}
function cdGop_(budget) {
  if (budget == null) budget = 1e9;
  var map = {}; try { map = JSON.parse(bigGet_('evCd') || '{}'); } catch (e) {}
  var now = new Date(), t = Utilities.formatDate(now, 'Asia/Ho_Chi_Minh', 'yyyy-MM-dd'), qua8 = +Utilities.formatDate(now, 'Asia/Ho_Chi_Minh', 'HH') >= 8;
  var tu = qua8 ? addDaysIso_(t, 1) : t, muon = calOnP_() ? cdMuon_(tu, addDaysIso_(t, CD_DAYS)) : {}, bo = !Object.keys(muon).length;
  var have = []; Object.keys(map).forEach(function (k) { map[k].forEach(function (x) { have.push({ i: x.i, d: x.d, s: k === '_gop' ? x.s : '', x: k === '_gop' ? x.x : 1, k: x.k || 0 }); }); });
  if (!have.length && bo) return 0;
  var cal = evCal_(), n = 0, keep = [], co = {};
  have.forEach(function (x) {
    if (x.d < (bo ? t : tu)) return; // đã báo xong: để trong lịch, thôi theo dõi
    if (!x.x && muon[x.d] && muon[x.d].t === x.s && !co[x.d]) { co[x.d] = 1; keep.push(x); return; }
    x.x = 1; if (budget <= 0) { CD_MORE_ = CD_HET_ = true; keep.push(x); return; } // xoá sau
    budget--; if (!calDel_(cal, x.i)) { x.k++; keep.push(x); CD_LOI_ = true; if (x.k < GONE_TRY) CD_MORE_ = true; } // Google lỗi: giữ ID, thử lại sau
  });
  Object.keys(muon).sort().forEach(function (d) {
    if (co[d]) return; if (budget <= 0) { CD_MORE_ = CD_HET_ = true; return; } budget--;
    var g = muon[d], p = d.split('-'), st = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2], 1, 0));
    var e = cal.createEvent(g.t, st, new Date(st.getTime() + 15 * 60000), { location: g.w, description: g.m }); e.removeAllReminders(); e.addPopupReminder(0);
    keep.push({ i: e.getId(), d: d, s: g.t }); n++;
  });
  bigSet_('evCd', JSON.stringify(keep.length ? { _gop: keep } : {}));
  return n;
}
// Làm tiếp phần đếm ngược còn dở sau khi lưu (hẹn chạy một lần sau 1 phút).
// Hẹn vào lichTuDong chứ không vào cdTiep: NapMayChu.gs chỉ mở ra lichTuDong, Google không tìm thấy cdTiep thì lần hẹn bị hỏng.
function cdHenBo_() { var P = props_(), id = P.getProperty('cdTrg'); ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'cdTiep' || id && t.getUniqueId() === id) ScriptApp.deleteTrigger(t); }); if (id) P.deleteProperty('cdTrg'); }
function cdHen_() { cdHenBo_(); props_().setProperty('cdTrg', ScriptApp.newTrigger('lichTuDong').timeBased().after(60 * 1000).create().getUniqueId()); }
// Việc chạy theo giờ dùng CHUNG khoá với lệnh lưu / xoá ngày từ app, nhưng chỉ giữ khoá từng đoạn ngắn (một ngày, vài nhắc) rồi nhả:
// trước đây chạy ngoài khoá nên sửa ngày đúng lúc đó thì danh sách nhắc bị ghi đè → nhắc thừa không ai xoá.
function khoa_(fn) { propsMoi_(); var lock = LockService.getScriptLock(); try { lock.waitLock(30000); } catch (e) { lock.waitLock(30000); } try { return fn(); } finally { lock.releaseLock(); } }
function calOnP_() { return props_().getProperty('calOn') === '1'; }
function cdTiep() { return lichGhi_(false); }
function lichGhi_(giaHan) { try { return lichChay_(giaHan); } catch (e) { loiMay_(e, { action: 'lịch tự chạy' }); throw e; } }
function lichChay_(giaHan) {
  var t0 = Date.now(), n = 0, more = false, gio = function () { return Date.now() - t0 < 240000; };
  khoa_(cdHenBo_);
  if (giaHan) khoa_(events_).forEach(function (e0) { // luôn giữ đủ các lần sắp tới của mỗi ngày; đọc lại ngày đó và danh sách nhắc TRONG khoá
    if (!gio()) { more = true; return; }
    khoa_(function () {
      var ev = events_().filter(function (x) { return x.id === e0.id; })[0]; if (!ev || !calOnP_()) return;
      var map = {}; try { map = JSON.parse(bigGet_('evCal') || '{}'); } catch (e) {}
      var cal = evCal_(), t = Utilities.formatDate(new Date(), 'Asia/Ho_Chi_Minh', 'yyyy-MM-dd'), m0 = n;
      var have = (map[ev.id] || []).filter(function (x) { return x.d && x.d >= t; }), days = have.map(function (x) { return x.d; });
      evOccs_(ev, CAL_YEARS).forEach(function (o) { if (days.indexOf(o.iso) < 0) { have.push(calMake_(cal, ev, o)); n++; } });
      if (n > m0 || have.length !== (map[ev.id] || []).length) { map[ev.id] = have; bigSet_('evCal', JSON.stringify(map)); } // lần đã qua để lại trong lịch, chỉ bỏ khỏi danh sách theo dõi
    });
  });
  if (khoa_(goneRun_)) more = true;
  for (var i = 0, tiep = true; tiep; i++) {
    if (!gio() || i >= 60) { more = true; break; }
    tiep = khoa_(function () { CD_MORE_ = CD_HET_ = CD_LOI_ = false; n += cdGop_(4); if (CD_MORE_ && !CD_HET_ || CD_LOI_) more = true; return CD_HET_ && !CD_LOI_; });
  }
  if (more) { try { khoa_(cdHen_); } catch (e) {} }
  return n;
}
// "Thứ Bảy, 30/01/2027 (23/12 âm)" – giống dòng dưới thẻ đếm ngược trong app
function cdWhen_(iso) {
  var p = iso.split('-'), w = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2])).getUTCDay(), L = AL.s2l(+p[2], +p[1], +p[0]);
  return ['Chủ Nhật', 'Thứ Hai', 'Thứ Ba', 'Thứ Tư', 'Thứ Năm', 'Thứ Sáu', 'Thứ Bảy'][w] + ', ' + p[2] + '/' + p[1] + '/' + p[0] + ' (' + L[0] + '/' + L[1] + (L[3] ? ' nhuận' : '') + ' âm)';
}
function addDaysIso_(iso, k) { var p = iso.split('-'), x = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2] + k)); return x.getUTCFullYear() + '-' + pad2_(x.getUTCMonth() + 1) + '-' + pad2_(x.getUTCDate()); }
function isoDiff_(a, b) { var A = a.split('-'), B = b.split('-'); return Math.round((Date.UTC(+B[0], +B[1] - 1, +B[2]) - Date.UTC(+A[0], +A[1] - 1, +A[2])) / 864e5); }

// Tự gia hạn: chạy hằng ngày (trigger), luôn giữ đủ 5 lần sắp tới cho mọi ngày giỗ → năm nào cũng có nhắc
function lichTuDong() { return lichGhi_(calOnP_()); } // đã tắt nhắc: chỉ còn việc xoá nốt
function calTrigger_(on) {
  var hen = props_().getProperty('cdTrg'); // giữ lần hẹn 1 phút đang chờ
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'lichTuDong' && t.getUniqueId() !== hen) ScriptApp.deleteTrigger(t); });
  if (on) ScriptApp.newTrigger('lichTuDong').timeBased().everyDays(1).atHour(3).create(); // hằng ngày: thêm thông báo đếm ngược, gia hạn nhắc
}

function calOn_(on) {
  var P = props_();
  P.setProperty('calOn', on ? '1' : '0');
  var err = '', n = 0;
  events_().forEach(function (ev) { if (err) return; err = calSync_(ev, !on, 2); if (!err && on) n++; });
  if (!err) { try { calTrigger_(on); } catch (e) { err = /permission|quyền|authoriz/i.test(e.message) ? 'Máy chủ chưa có quyền tự chạy hằng tháng – mở Apps Script, chạy hàm capQuyen một lần' : e.message; } }
  if (err) { P.setProperty('calOn', '0'); try { calTrigger_(false); } catch (e) {} }
  return { ok: !err, error: err, calOn: !err && on, n: n };
}

/* ---------- Ngày giỗ & sự kiện (lịch vạn niên) ---------- */
// {id, n: tên, k: gio|sn|khac, cal: am|duong, d, m, y: năm mất / năm sinh (tuỳ chọn), r: nhắc trước (ngày), note}
function events_() {
  try { return JSON.parse(bigGet_('events') || '[]'); } catch (e) { return []; }
}

function evSave_(e) {
  var n = String(e.n || '').trim().slice(0, 80);
  var d = Math.round(+e.d), m = Math.round(+e.m), DM = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]; // 29/02 dương: năm thường nhắc vào 28/02; 30 âm: tháng thiếu nhắc vào 29
  if (!n) return { ok: false, error: 'Nhập tên (vd: Sinh nhật mẹ)' };
  if (!(d >= 1 && d <= (e.cal === 'duong' ? DM[m - 1] || 0 : 30)) || !(m >= 1 && m <= 12)) return { ok: false, error: 'Ngày tháng không hợp lệ' };
  var ev = {
    id: String(e.id || newId_()), n: n,
    k: ['gio', 'sn', 'khac'].indexOf(e.k) >= 0 ? e.k : 'gio',
    cal: e.cal === 'duong' ? 'duong' : 'am', d: d, m: m,
    y: +e.y >= 1900 && +e.y <= 2100 ? Math.round(+e.y) : 0,
    r: Math.max(0, Math.min(60, Math.round(+e.r || 0))),
    note: String(e.note || '').slice(0, 200),
    cd: e.cd ? 1 : 0 // đếm ngược mỗi ngày (thông báo "còn N ngày" trên điện thoại)
  };
  var list = events_(), i = -1;
  for (var j = 0; j < list.length; j++) if (list[j].id === ev.id) i = j;
  if (i >= 0) list[i] = ev; else list.push(ev);
  if (list.length > 200) return { ok: false, error: 'Tối đa 200 sự kiện' };
  bigSet_('events', JSON.stringify(list));
  var ce = calSync_(ev, false, 3); // vài ngày đầu ngay, phần còn lại máy chủ làm tiếp sau 1 phút
  if (!ce && ev.cd && props_().getProperty('calOn') === '1') { try { calTrigger_(true); } catch (er) {} } // bản cũ hẹn giờ hằng tháng → đổi sang hằng ngày
  return { ok: true, ev: ev, events: list, calErr: ce };
}

function evDel_(id) {
  var list = events_().filter(function (x) { return x.id !== id; });
  bigSet_('events', JSON.stringify(list)); // bỏ khỏi danh sách trước, đếm ngược gộp tính lại theo danh sách mới
  var ce = calSync_({ id: id }, true, 3);
  if (ce) { try { cdHen_(); } catch (e) {} } // Google Calendar đang lỗi → máy chủ tự xoá nhắc sau
  return { ok: true, events: list, calErr: ce };
}

/* ---------- Ảnh gia đình (thư mục trên Google Drive) ----------
   App thu nhỏ ảnh trên điện thoại (cạnh dài ≤ 1600 px) rồi tải lên; ngày chụp + chú thích + người tải lưu ở phần mô tả tệp (JSON).
   Ảnh bỏ thẳng vào thư mục trên Drive cũng hiện: ngày lấy theo tên tệp (2025-06-12…, IMG_20250612…) hoặc ngày tải lên. */
var PHOTO_DIR = 'Ảnh gia đình – Thu chi';
function pgen_() { return props_().getProperty('pgen') || '1'; }
function phLock_(fn) {
  var lock = LockService.getScriptLock(); lock.waitLock(20000);
  try { var r = fn(); props_().setProperty('pgen', Date.now().toString(36) + Math.random().toString(36).slice(2, 5)); r.pgen = pgen_(); return r; } finally { lock.releaseLock(); }
}
function photoDir_() {
  var P = props_(), id = P.getProperty('photoDir'), f = null;
  if (id) { try { f = DriveApp.getFolderById(id); if (f.isTrashed && f.isTrashed()) f = null; } catch (e) { f = null; } }
  if (!f) { f = DriveApp.createFolder(PHOTO_DIR); P.setProperty('photoDir', f.getId()); }
  return f;
}
function photoMeta_(f, tz) {
  var m = {}; try { m = JSON.parse(f.getDescription() || '{}') || {}; } catch (e) {}
  var name = f.getName(), base = name.replace(/\.[a-z0-9]+$/i, ''), d = m.d || '', x;
  if (!d && (x = base.match(/(20\d{2})[-_.]?(\d{2})[-_.]?(\d{2})/))) d = x[1] + '-' + x[2] + '-' + x[3];
  if (!d) d = Utilities.formatDate(f.getDateCreated(), tz, 'yyyy-MM-dd');
  var cap = m.cap !== undefined ? m.cap : (/^(img|dsc|pxl|photo|image)?[_\- ]?\d/i.test(base) ? '' : base.replace(/[_]+/g, ' '));
  return { id: f.getId(), d: d, cap: String(cap || '').slice(0, 80), u: m.u || '', sz: f.getSize() };
}
function photoList_(known) {
  if (known && known === pgen_()) return { ok: true, same: true, pgen: known };
  var c = cache_(), key = 'photos:' + pgen_(), hit = c && c.get(key);
  if (hit) return JSON.parse(hit);
  var dir = photoDir_(), it = dir.getFiles(), out = [], tz = 'Asia/Ho_Chi_Minh';
  while (it.hasNext()) { var f = it.next(); if (/^image\//.test(f.getMimeType())) out.push(photoMeta_(f, tz)); }
  out.sort(function (a, b) { return a.d < b.d ? 1 : a.d > b.d ? -1 : 0; });
  var res = { ok: true, photos: out, dir: dir.getId(), pgen: pgen_() };
  try { if (c) c.put(key, JSON.stringify(res), 600); } catch (e) {}
  return res;
}
// Đọc lại thư mục thật: ảnh bỏ thẳng vào Drive (hoặc xoá trên Drive) mà app chưa biết → đổi mã ảnh để mọi máy cùng tải lại
function photoFresh_(known) {
  var c = cache_(), g = pgen_(); if (c) c.remove('photos:' + g);
  var r = photoList_(''), sig = hash_('ph', JSON.stringify(r.photos));
  if (sig !== props_().getProperty('phSig')) khoa_(function () { props_().setProperty('phSig', sig); props_().setProperty('pgen', Date.now().toString(36) + Math.random().toString(36).slice(2, 5)); });
  r.pgen = pgen_(); return known && known === r.pgen ? { ok: true, same: true, pgen: known, dir: r.dir } : r;
}
// Chỉ đụng tới ảnh NẰM TRONG thư mục "Ảnh gia đình" (dùng chung cho xem, sửa, xoá) – máy chủ có quyền cả Drive nên phải tự chặn
function phFile_(id) {
  var dir = photoDir_().getId(), f = null, ok = false;
  try { f = DriveApp.getFileById(String(id || '')); } catch (e) {}
  if (f && !f.isTrashed()) { var ps = f.getParents(); while (ps.hasNext()) if (ps.next().getId() === dir) ok = true; }
  if (!ok || !/^image\//.test(f.getMimeType())) throw new Error('Không tìm thấy ảnh này trong thư mục Ảnh gia đình');
  return f;
}
// loại ảnh thật, đọc từ những byte đầu của tệp
function imgKind_(b64) { var h = String(b64 || '').slice(0, 24); return /^\/9j\//.test(h) ? ['image/jpeg', '.jpg'] : /^iVBORw0KGgo/.test(h) ? ['image/png', '.png'] : /^R0lGOD/.test(h) ? ['image/gif', '.gif'] : /^UklGR/.test(h) ? ['image/webp', '.webp'] : null; }
function photoUp_(b) {
  if (!b.b64) return { ok: false, error: 'Không có ảnh' };
  var kd = imgKind_(b.b64); if (!kd) return { ok: false, error: 'Tệp này không phải ảnh JPG, PNG, GIF hay WEBP' };
  if (String(b.b64).length > 8e6) return { ok: false, error: 'Ảnh lớn hơn 6 MB' };
  var d = isoOk_(b.d) ? b.d : Utilities.formatDate(new Date(), 'Asia/Ho_Chi_Minh', 'yyyy-MM-dd');
  var cap = String(b.cap || '').trim().slice(0, 80);
  var blob = Utilities.newBlob(Utilities.base64Decode(b.b64), kd[0], d + (cap ? ' ' + cap.replace(/[\\/:*?"<>|]/g, '') : '') + kd[1]);
  var f = photoDir_().createFile(blob);
  f.setDescription(JSON.stringify({ d: d, cap: cap, u: ME_ }));
  return { ok: true, photo: photoMeta_(f, 'Asia/Ho_Chi_Minh') };
}
function photoEdit_(b) {
  var f = phFile_(b.id), m = {};
  try { m = JSON.parse(f.getDescription() || '{}') || {}; } catch (e) {}
  if (b.d !== undefined && isoOk_(b.d)) m.d = b.d;
  if (b.cap !== undefined) m.cap = String(b.cap).trim().slice(0, 80);
  f.setDescription(JSON.stringify(m));
  return { ok: true, photo: photoMeta_(f, 'Asia/Ho_Chi_Minh') };
}
function photoDel_(id) { phFile_(id).setTrashed(true); return { ok: true }; }
// lấy ảnh cỡ s (px cạnh dài): ảnh nhỏ (app đã thu nhỏ) gửi nguyên; ảnh lớn bỏ thẳng trên Drive → dùng ảnh thu nhỏ của Drive
function photoGet_(id, s) {
  var f = phFile_(id), blob = null;
  if (f.getSize() > 1500000 || s <= 300) {
    try {
      var r = UrlFetchApp.fetch('https://www.googleapis.com/drive/v3/files/' + id + '?fields=thumbnailLink', { headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, muteHttpExceptions: true });
      var link = (JSON.parse(r.getContentText()) || {}).thumbnailLink;
      if (link) { var t = UrlFetchApp.fetch(link.replace(/=s\d+$/, '') + '=s' + Math.min(1600, s), { headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, muteHttpExceptions: true }); if (t.getResponseCode() === 200) blob = t.getBlob(); }
    } catch (e) {}
    if (!blob && f.getSize() > 1500000) { try { blob = f.getThumbnail(); } catch (e) {} }
  }
  if (!blob) blob = f.getBlob();
  return { ok: true, id: id, mime: blob.getContentType() || 'image/jpeg', b64: Utilities.base64Encode(blob.getBytes()) };
}

/* ---------- Sheet ---------- */
function sheet_() {
  var ss = SpreadsheetApp.getActive();
  var sh = ss.getSheetByName(SHEET);
  if (!sh) {
    sh = ss.insertSheet(SHEET);
    sh.getRange(1, 1, 1, NCOL).setValues([HEAD]).setFontWeight('bold').setBackground('#e6f2ec');
    sh.setFrozenRows(1);
    sh.getRange('B:B').setNumberFormat('dd/mm/yyyy');
    sh.getRange('E:E').setNumberFormat('#,##0');
    sh.setColumnWidth(1, 90); sh.setColumnWidth(6, 260); sh.setColumnWidth(8, 300);
  }
  if (props_().getProperty('cols') !== String(NCOL)) { // sổ cũ: thêm tiêu đề các cột mới (K nguồn tiền, L người ghi)
    var hd = sh.getRange(1, 1, 1, NCOL).getValues()[0];
    for (var i = 10; i < NCOL; i++) if (!hd[i]) sh.getRange(1, i + 1).setValue(HEAD[i]).setFontWeight('bold').setBackground('#e6f2ec');
    props_().setProperty('cols', String(NCOL));
  }
  return sh;
}

function tz_() {
  try { return SpreadsheetApp.getActive().getSpreadsheetTimeZone() || 'Asia/Ho_Chi_Minh'; } catch (e) { return 'Asia/Ho_Chi_Minh'; }
}

// ngày có thật trên lịch (31/02 → không)
function isoOk_(iso) { var m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})$/); if (!m || +m[1] < 1900 || +m[1] > 2200) return false; var x = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])); return x.getUTCMonth() === +m[2] - 1 && x.getUTCDate() === +m[3]; }
function isoOf_(v, tz) { var x = isoOf0_(v, tz); return isoOk_(x) ? x : ''; }
function isoOf0_(v, tz) {
  if (v instanceof Date && !isNaN(v)) return Utilities.formatDate(v, tz, 'yyyy-MM-dd');
  var s = String(v || '').trim(), m;
  if ((m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/))) return m[1] + '-' + pad_(m[2]) + '-' + pad_(m[3]);
  if ((m = s.match(/^(\d{1,2})[\/.\-](\d{1,2})$/))) s = s + '/' + Utilities.formatDate(new Date(), 'Asia/Ho_Chi_Minh', 'yyyy'); // thiếu năm → năm nay (lùi năm nếu ra tương lai)
  if ((m = s.match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2,4})/))) {
    var y = m[3].length === 2 ? '20' + m[3] : m[3];
    return y + '-' + pad_(m[2]) + '-' + pad_(m[1]);
  }
  return '';
}

// Máy POS in ngày kiểu Mỹ MM/DD/YYYY ("12/11/2026" = 11/12/2026) → đọc kiểu Việt ra 12/11, lệch cả tháng.
// Ngày đọc được xa hơn 20 ngày (hoặc ở tương lai) mà đảo ngày ↔ tháng lại ra ngày trong 20 ngày gần đây → lấy ngày đảo.
function swapD_(iso) { var m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})$/); return !m || +m[3] > 12 || +m[2] > 31 || m[2] === m[3] ? '' : m[1] + '-' + m[3] + '-' + m[2]; }
function dayDiff_(a, b) { return Math.round((Date.parse(a + 'T00:00:00Z') - Date.parse(b + 'T00:00:00Z')) / 864e5); }
function billDateFix_(iso, today) {
  if (!iso || !today) return iso;
  var k = dayDiff_(today, iso); if (k >= -1 && k <= 20) return iso;
  var s = swapD_(iso), k2 = s ? dayDiff_(today, s) : -1;
  return k2 >= 0 && k2 <= 20 ? s : iso;
}

function pad_(n) { n = String(n); return n.length < 2 ? '0' + n : n; }

function dateOf_(iso) {
  var m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m || !isoOk_(iso)) return '';
  // 12:00 giờ VN – không lệch ngày dù múi giờ dự án khác nhau
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], 5, 0, 0));
}

// số tiền: "1.250.000đ", "1,250,000", "235k", "1,5 triệu", "235.000,00" → số nguyên
function numOf_(v) {
  if (typeof v === 'number') return Math.round(v);
  var t = String(v || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/\s+/g, ''), m = t.match(/^-?([\d.,]+)(k|nghin|ngan|tr|trieu|m)?/);
  if (!m) return 0;
  var d = m[1], mul = !m[2] ? 1 : /^(k|nghin|ngan)$/.test(m[2]) ? 1e3 : 1e6;
  if (mul > 1 && /^\d+[.,]\d{1,3}$/.test(d) && !(mul === 1e3 && /[.,]\d{3}$/.test(d))) return Math.round(parseFloat(d.replace(',', '.')) * mul);
  d = d.replace(/[.,]\d{1,2}$/, '').replace(/[^\d]/g, ''); // bỏ phần lẻ ",00"
  return d ? Math.round(+d * mul) : 0;
}

function newId_() { return Utilities.getUuid().replace(/-/g, '').slice(0, 10); }

// "Phiên bản" của một dòng = mã băm nội dung: máy gửi kèm rv đã thấy; khác rv hiện tại nghĩa là máy khác (hoặc ai đó sửa tay trong Sheet) đã đổi.
function rvOf_(o) {
  var s = JSON.stringify([o.d, o.t, o.v || '', o.c, o.a, o.n, o.p, o.x, o.w, o.u, o.j, o.jr, o.g || '', o.l || '']), h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (var i = 0; i < s.length; i++) { var c = s.charCodeAt(i); h1 = Math.imul(h1 ^ c, 2654435761); h2 = Math.imul(h2 ^ c, 1597334677); }
  h1 = Math.imul(h1 ^ h1 >>> 16, 2246822507) ^ Math.imul(h2 ^ h2 >>> 13, 3266489909); h2 = Math.imul(h2 ^ h2 >>> 16, 2246822507) ^ Math.imul(h1 ^ h1 >>> 13, 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}
function rowOut_(r, tz) {
  var nv = novOf_(r[2]);
  var o = {
    id: String(r[0]),
    d: isoOf_(r[1], tz),
    t: nv ? 'no' : /chuy|rut|nop/i.test(normVN_(r[2])) ? 'ck' : /thu/i.test(String(r[2])) ? 'thu' : 'chi', // ck = chuyển giữa tiền mặt và ngân hàng
    c: String(r[3] || ''),
    a: Math.abs(numOf_(r[4])),
    n: String(r[5] || ''),
    p: String(r[6] || ''),
    x: String(r[7] || ''),
    s: /bill|ảnh/i.test(String(r[8])) ? 'bill' : 'tay',
    at: r[9] instanceof Date ? Utilities.formatDate(r[9], tz, 'dd/MM/yyyy HH:mm') : String(r[9] || ''),
    w: walOf_(r[10]),
    u: /^v/i.test(normVN_(r[11])) ? 'v' : 'c',  // để trống = chồng (chủ sổ)
    j: String(r[12] || '').trim(), jr: r[12] && !nv ? jrOf_(r[13]) : ''
  };
  if (nv) o.v = nv;
  if (r[14]) o.g = String(r[14]);
  if (r[15]) o.l = String(r[15]); // trả nợ / thu nợ / lãi của đúng khoản vay nào (mã khoản vay)
  o.rv = rvOf_(o);
  return o;
}

// nguồn tiền: 'tm' tiền mặt, 'nh' ngân hàng (gồm thẻ, chuyển khoản, ví điện tử), '' chưa ghi
function walOf_(v) { var s = normVN_(v); return /tien mat|\bcash\b|^tm$/.test(s) ? 'tm' : /ngan hang|bank|\bthe\b|chuyen khoan|^nh$|^ck$/.test(s) ? 'nh' : ''; }
function rowIn_(o) {
  var src = o.s === 'bill' ? 'Ảnh bill' : 'Nhập tay';
  return [
    String(o.id || newId_()),
    dateOf_(o.d),
    o.t === 'no' ? (NOV[o.v] || 'Vay') : o.t === 'ck' ? 'Chuyển' : o.t === 'thu' ? 'Thu' : 'Chi',
    String(o.c || '').slice(0, 60),
    Math.abs(numOf_(o.a)),
    String(o.n || '').slice(0, 300),
    String(o.p || '').slice(0, 120),
    String(o.x || '').slice(0, 3000),
    src,
    Utilities.formatDate(new Date(), tz_(), 'dd/MM/yyyy HH:mm'),
    o.w === 'tm' ? 'Tiền mặt' : o.w === 'nh' ? 'Ngân hàng' : '',
    (o.u || ME_) === 'v' ? 'Vợ' : 'Chồng',
    String(o.j || '').trim().slice(0, 60), o.j && o.t !== 'no' ? (JROLE[o.jr] || '') : '',
    String(o.g || '').slice(0, 40), String(o.l || '').slice(0, 41)
  ];
}

function list_(gen, nr) {
  propsChup_();
  try { return listDoc_(gen, nr); } finally { propsMoi_(); }
}
function listDoc_(gen, nr) {
  if (props_().getProperty('wal')) withLock_(function () {}); // lần ghi trước dở dang → khôi phục rồi mới đọc
  // nr (máy gửi kèm mỗi phút): số dòng Sheet đã thấy; khác → có người thêm / xoá dòng ngoài app, đọc lại dù gen đứng yên
  if (nr && gen === gen_() && sheet_().getLastRow() !== +nr) bump_();
  if (gen && gen === gen_()) return { ok: true, same: true, gen: gen, pgen: pgen_(), ver: VER, ui: ui_() };
  // khoá bộ nhớ đệm = gen + số dòng Sheet (thêm dòng tay mà onEdit không chạy vẫn đọc lại); giữ tối đa 10 phút
  // Chốt gen + số dòng TRƯỚC khi đọc: nếu máy khác ghi trong lúc đang đọc, sổ vừa đọc vẫn mang gen cũ
  // → máy hỏi sẽ tải lại lần sau, và không cất sổ cũ dưới gen mới (trước: khoản vừa ghi "biến mất" tới lần ghi sau).
  if (props_().getProperty('cdGop') !== '1') { props_().setProperty('cdGop', '1'); if (calOnP_()) { try { khoa_(cdHen_); } catch (e) {} } } // vừa lên bản gộp thông báo: đổi ngay sau 1 phút
  var g = gen_(), nrow = sheet_().getLastRow(), key = g + ':' + nrow, rows = rowsCached_(key);
  if (!rows) { propsMoi_(); rows = rowsRead_(); if (gen_() === g) rowsPut_(key, rows); } // so gen với số THẬT, không phải bản chụp
  if (!PS_) propsChup_();
  return {
    ok: true, gen: g, nr: nrow, rows: rows, me: ME_, users: users_(), cats: cats_(), budget: budget_(), bal: bal_(), projects: projects_(), dupNo: dupNo_(), ui: ui_(), pgen: pgen_(), events: events_(), calOn: props_().getProperty('calOn') === '1', ver: VER,
    hasKey: !!props_().getProperty('gemKey'),
    model: props_().getProperty('gemModel') || ''
  };
}
// Sổ đọc từ Sheet được giữ trong bộ nhớ đệm theo "đời" dữ liệu (gen): máy thứ hai, thứ ba hỏi cùng lúc
// không phải đọc lại cả Sheet → đồng bộ nhanh hơn. Ghi / sửa tay Sheet → gen đổi → tự đọc lại.
function rowsCached_(g) {
  var c = cache_(); if (!c) return null;
  try {
    var n = +(c.get('L:' + g + ':n') || 0); if (!n) return null;
    var s = ''; for (var i = 0; i < n; i++) { var p = c.get('L:' + g + ':' + i); if (p == null) return null; s += p; }
    return JSON.parse(s);
  } catch (e) { return null; }
}
function rowsPut_(g, rows) {
  var c = cache_(); if (!c) return;
  try {
    var s = JSON.stringify(rows), K = 90000, n = Math.ceil(s.length / K) || 1;
    if (n > 80) return; // sổ quá lớn cho bộ nhớ đệm → luôn đọc Sheet
    for (var i = 0; i < n; i++) c.put('L:' + g + ':' + i, s.slice(i * K, (i + 1) * K), 600);
    c.put('L:' + g + ':n', String(n), 600);
  } catch (e) {}
}
// Dòng gõ tay trong Sheet chưa có ID → gán ID để sửa được trong app. Việc gán làm trong khoá và đọc lại Sheet
// trong khoá: máy khác đang thêm / xoá dòng cùng lúc thì ID không bị ghi nhầm sang dòng khác.
function rowsRead_() {
  var rows = rowsScan_(false);
  return rows || withLock_(function () { return rowsScan_(true); });
}
function rowsScan_(fixIds) {
  var sh = sheet_(), tz = tz_();
  var n = sh.getLastRow() - 1, rows = [];
  if (n > 0) {
    var vals = sh.getRange(2, 1, n, NCOL).getValues();
    var fix = [];
    for (var i = 0; i < vals.length; i++) {
      var r = vals[i];
      if (r[1] === '' && r[4] === '') continue;
      if (!r[0]) { if (!fixIds) return null; r[0] = newId_(); fix.push([i + 2, r[0]]); }
      rows.push(rowOut_(r, tz));
    }
    fix.forEach(function (f) { sh.getRange(f[0], 1).setValue(f[1]); });
  }
  return rows;
}

function idRows_(sh) {
  var n = sh.getLastRow() - 1, map = {};
  if (n <= 0) return map;
  var ids = sh.getRange(2, 1, n, 1).getValues();
  for (var i = 0; i < ids.length; i++) if (ids[i][0]) map[String(ids[i][0])] = i + 2;
  return map;
}

/* ---------- Quy tắc vay nợ ---------- */
/*QTNO*//* QUY TẮC VAY NỢ – dùng chung nguyên văn cho máy chủ (Code.gs) và app (index.html); sửa ở chung/quy-tac-no.js rồi chạy ghep.sh.
   Duyệt từng ngày theo thứ tự (cùng ngày: vay trước, trả sau; trả đích danh trước, tự trừ sau; rồi theo mã khoản):
   - trả có l = mã khoản vay: chỉ trừ đúng khoản đó, khoản đó phải đã phát sinh;
   - trả không ghi l: trừ khoản cũ nhất trong các khoản ĐÃ phát sinh tới ngày trả. Khoản vay về sau không làm đổi phân bổ trước đó.
   - l trỏ tới khoản không còn: "mất khoản vay" – không tự chuyển sang khoản khác. */
var NOQT = (function () {
  var IN = { vay: 'vay', cho: 'cho' }, BACK = { tra: 'vay', thu: 'cho' };
  function nm(s) { return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/\s+/g, ' ').trim(); }
  function party(r) { return r.c === 'Vợ chồng' ? 'vc:' : (r.c === 'Ngân hàng' ? 'nh:' : 'cn:') + nm(r.p); }
  function key(r) { return (r.u || 'c') + '|' + party(r); }
  function goc(r) { return !!r && r.t === 'no' && !!(IN[r.v] || BACK[r.v]); } // khoản gốc (không phải tiền lãi)
  function run(rows, asOf) { // các dòng của MỘT người với MỘT đối tác
    var by = {}, o = { loans: [], over: 0, lost: 0, early: 0, bad: [], alloc: {}, name: '' };
    var L = rows.filter(function (r) { return goc(r) && (!asOf || asOf === '*' || r.d <= asOf); }).sort(function (a, b) {
      return a.d < b.d ? -1 : a.d > b.d ? 1 : (IN[a.v] ? 0 : a.l ? 1 : 2) - (IN[b.v] ? 0 : b.l ? 1 : 2) || (String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0);
    }), all = {}, sum = { vay: 0, tra: 0, cho: 0, thu: 0 };
    rows.forEach(function (r) { if (goc(r) && IN[r.v]) all[r.id] = r; });
    L.forEach(function (r) {
      o.name = r.p || o.name; sum[r.v] += r.a;
      if (IN[r.v]) { by[r.id] = { id: r.id, r: r, side: r.v, a: r.a, paid: 0 }; o.loans.push(by[r.id]); return; }
      var s = BACK[r.v], left = r.a, al = o.alloc[r.id] = [], give = function (x) { var k = Math.min(left, x.a - x.paid); if (k > 0) { x.paid += k; left -= k; al.push([x.id, k]); } };
      var no = function (code, x, n) { o.bad.push({ code: code, id: r.id, d: r.d, v: r.v, n: n, one: x ? { id: x.id, d: (x.r || x).d, a: x.a, paid: x.paid || 0 } : null, back: sum[r.v], lent: sum[s] }); };
      if (r.l) {
        var x = by[r.l];
        if (x && x.side === s) { give(x); if (left > 0) { o.over += left; no('over', x, left); } }
        else if (all[r.l] && all[r.l].v === s) { o.early++; no('early', all[r.l], left); }
        else { o.lost++; no('lost', null, left); }
      } else { o.loans.forEach(function (x) { if (left > 0 && x.side === s) give(x); }); if (left > 0) { o.over += left; no('over', null, left); } }
    });
    o.loans.forEach(function (x) { x.left = x.a - x.paid; });
    o.sum = sum; o.owe = sum.vay - sum.tra; o.due = sum.cho - sum.thu;
    return o;
  }
  function split(rows) { var m = {}; rows.forEach(function (r) { if (r.t === 'no') { var k = key(r); (m[k] = m[k] || []).push(r); } }); return m; }
  function num(n) { return (n < 0 ? '-' : '') + String(Math.abs(Math.round(n))).replace(/\B(?=(\d{3})+(?!\d))/g, '.'); }
  function dv(d) { return String(d || '').split('-').reverse().join('/'); }
  // So sổ trước và sau thay đổi; chỉ báo khi thay đổi này làm sai THÊM ở đúng đối tác bị đụng tới (sổ cũ sai sẵn không chặn việc khác).
  // touched: các dòng cũ và mới bị đụng tới. Trả null hoặc { code, key, left (dư mới nhất của sổ trước), msg }.
  function check(before, after, touched) {
    var ks = {}, B = split(before), A = split(after), out = null;
    touched.forEach(function (r) { if (r && r.t === 'no') ks[key(r)] = 1; });
    Object.keys(ks).some(function (k) {
      var b = run(B[k] || []), a = run(A[k] || []), code = a.lost > b.lost ? 'lost' : a.early > b.early ? 'early' : a.over > b.over ? 'over' : ''; if (!code) return false;
      var L = a.bad.filter(function (x) { return x.code === code; }), x = L[L.length - 1], ra = x.v === 'tra', vc = /\|vc:$/.test(k), ten = vc ? 'người kia' : a.name || b.name || 'người này', left = Math.max(0, ra ? b.owe : b.due), m;
      var T = function (n) { return num(n) + ' đ'; }, lo = ra ? 'vay' : 'cho vay';
      if (code === 'lost') m = 'Khoản ' + lo + ' này còn ' + a.lost + ' lần ' + (ra ? 'trả' : 'thu') + ' ghi đích danh cho nó. Xoá các lần đó, hoặc chuyển sang khoản khác trước.';
      else if (code === 'early') m = 'Khoản ' + lo + ' ngày ' + dv(x.one.d) + ': ngày ' + (ra ? 'trả ' : 'thu ') + dv(x.d) + ' trước ngày vay.';
      else if (x.one) m = 'Khoản ' + lo + ' ngày ' + dv(x.one.d) + ', ' + T(x.one.a) + ': số đã ' + (ra ? 'trả' : 'thu') + ' sẽ lớn hơn số đã vay ' + T(x.n) + '. Chọn khoản khác hoặc sửa lại số tiền.';
      else m = 'Tính đến ngày ' + dv(x.d) + ', số đã ' + (ra ? 'trả cho ' : 'thu của ') + ten + ' (' + T(x.back) + ') sẽ lớn hơn số đã ' + lo + ' (' + T(x.lent) + '). Kiểm tra lại số tiền và ngày.';
      if (code === 'over') m += ' Sổ chung hiện còn ' + (ra ? 'nợ ' : 'phải thu ') + T(left) + '.';
      out = { code: code, key: k, left: left, msg: m }; return true;
    });
    return out;
  }
  // các lần trả KHÔNG bị sửa mà bị tính sang khoản vay khác sau thay đổi (vd. ghi thêm một lần trả lùi ngày)
  function moved(before, after, touched) {
    var ks = {}, B = split(before), A = split(after), dem = {}, skip = {}; // hai vế vợ chồng tính là một lần
    touched.forEach(function (r) { if (r) { skip[r.id] = 1; if (r.t === 'no') ks[key(r)] = 1; } });
    Object.keys(ks).forEach(function (k) { var b = run(B[k] || []).alloc, a = run(A[k] || []).alloc; Object.keys(b).forEach(function (id) { if (!skip[id] && a[id] && JSON.stringify(a[id]) !== JSON.stringify(b[id])) dem[id.replace(/~$/, '')] = 1; }); });
    return Object.keys(dem).length;
  }
  return { nm: nm, party: party, key: key, goc: goc, run: run, split: split, check: check, moved: moved };
})();/*END QTNO*/

/* ---------- Ghi sổ an toàn ---------- */
// Cột chữ: Google Sheets tự biến "=…", "+…" thành công thức, "0912…" thành số, "12/11/2026" thành ngày.
// Thêm dấu nháy đơn ở đầu (Sheets hiểu là "đây là chữ", không hiện trong ô), ghi xong đọc lại để chắc chắn.
var TXT_COL = [0, 3, 5, 6, 7, 12, 14, 15];
function txtRisk_(s) { return typeof s === 'string' && (/^[=+\-@']/.test(s) || /^[\d.,:\/ \-]+(e[+\-]?\d+)?%?$/i.test(s) && s !== '' || /^(true|false)$/i.test(s)); }
function putRows_(sh, r0, rows) {
  var risk = [];
  var v = rows.map(function (r, i) { r = r.slice(); TXT_COL.forEach(function (c) { if (txtRisk_(r[c])) { risk.push([i, c]); r[c] = "'" + r[c]; } }); return r; });
  var rg = sh.getRange(r0, 1, v.length, NCOL); rg.setValues(v);
  if (!risk.length) return;
  var got = rg.getValues(), fx = rg.getFormulas();
  risk.forEach(function (x) {
    var want = rows[x[0]][x[1]]; if (!fx[x[0]][x[1]] && String(got[x[0]][x[1]]) === want) return;
    sh.getRange(r0 + x[0], x[1] + 1).setNumberFormat('@').setValue(want); // dự phòng: đặt ô thành văn bản thuần
  });
}
// Nhật ký phục hồi: ghi / xoá nhiều vùng rời nhau không phải một thao tác duy nhất. Trước khi ghi lưu bản cũ + mới;
// xong thì xoá nhật ký. Lỗi hoặc bị Google ngắt giữa chừng → lần gọi kế tiếp (walUndo_) đưa mọi dòng về bản cũ.
function walPack_(r) { return r.map(function (x) { return x instanceof Date ? { $d: x.getTime() } : x; }); }
function walOpen_(r) { return r.map(function (x) { return x && x.$d ? new Date(x.$d) : x; }); }
function walUndo_() {
  var w = null; try { w = JSON.parse(bigGet_('wal') || 'null'); } catch (e) {}
  if (w) {
    var sh = sheet_(), tz = tz_(), at = idRows_(sh), add = [], bo = [];
    w.rows.forEach(function (x) {
      if (!x[1]) { var q = at[x[0]]; if (q && rowOut_(sh.getRange(q, 1, 1, NCOL).getValues()[0], tz).rv === rowOut_(walOpen_(x[2]), tz).rv) bo.push(q); return; } // dòng mới thêm trong lần ghi dở → bỏ
      var old = walOpen_(x[1]), r = at[x[0]]; if (!r) { if (w.op === 'del') add.push(old); return; }
      if (!x[2]) return;
      var now = rowOut_(sh.getRange(r, 1, 1, NCOL).getValues()[0], tz).rv;
      if (now !== rowOut_(old, tz).rv && now === rowOut_(walOpen_(x[2]), tz).rv) putRows_(sh, r, [old]); // dòng ai đó vừa sửa tay thì để nguyên
    });
    if (add.length) putRows_(sh, sh.getLastRow() + 1, add);
    bo.sort(function (a, b) { return b - a; }).forEach(function (r) { sh.deleteRows(r, 1); });
    Logger.log('Đã khôi phục lần ghi dở dang: ' + w.rows.length + ' dòng');
  }
  bigDel_('wal');
}
function walRun_(op, rows, fn) { // rows: [[id, dòng cũ, dòng mới | null]]
  bigSet_('wal', JSON.stringify({ op: op, rows: rows.map(function (x) { return [x[0], x[1] ? walPack_(x[1]) : null, x[2] ? walPack_(x[2]) : null]; }) }));
  try { fn(); } catch (e) { try { walUndo_(); } catch (e2) {} throw e; }
  bigDel_('wal');
}
// Lịch sử thay đổi: mỗi lần sửa / xoá ghi lại ai, lúc nào, nội dung trước và sau (trang tính riêng, giữ 5.000 dòng gần nhất)
var LOG_SHEET = 'NHẬT KÝ SỬA', LOG_MAX = 5000;
function logE_(act, list) { // list: [[cũ, mới | null]] dạng rowOut_
  try {
    var ss = SpreadsheetApp.getActive(), sh = ss.getSheetByName(LOG_SHEET), t = Utilities.formatDate(new Date(), tz_(), 'dd/MM/yyyy HH:mm:ss'), who = users_()[ME_];
    if (!sh) { sh = ss.insertSheet(LOG_SHEET); sh.getRange(1, 1, 1, 6).setValues([['Lúc', 'Ai', 'Việc', 'ID', 'Trước', 'Sau']]).setFontWeight('bold'); sh.setFrozenRows(1); }
    sh.getRange(sh.getLastRow() + 1, 1, list.length, 6).setValues(list.map(function (x) { return [t, who, act, "'" + x[0].id, JSON.stringify(x[0]).slice(0, 4000), x[1] ? JSON.stringify(x[1]).slice(0, 4000) : '']; }));
    var n = sh.getLastRow() - 1; if (n > LOG_MAX) sh.deleteRows(2, n - LOG_MAX + 500);
  } catch (e) { Logger.log('Chưa ghi được nhật ký sửa: ' + e.message); loiMay_(e, { action: 'nhật ký sửa' }); }
}
/* ---------- Nhật ký lỗi ----------
   Lỗi trong app và lỗi máy chủ ghi vào trang tính riêng 'NHẬT KÝ LỖI' (chỉ chủ Google Sheet mở được; trong app chỉ chủ sổ xem được).
   Tối đa 500 dòng, đầy thì bỏ dòng cũ nhất. Lỗi giống hệt nhau gộp một dòng, đếm số lần. Mọi hàm ở đây nuốt lỗi của chính nó: ghi không được thì thôi,
   không làm hỏng lệnh đang chạy. Dùng khoá riêng (khoá tài liệu), không chen vào khoá lưu sổ; không đổi "đời" dữ liệu. */
/*LOCLOI*//* LỌC NỘI DUNG LỖI – dùng chung nguyên văn cho máy chủ (Code.gs) và app (index.html). Bỏ mật khẩu, mã phiên, khoá, số tiền, số điện thoại,
   email, địa chỉ web và chữ người dùng nhập; chỉ giữ phần giúp tìm ra chỗ hỏng. Sửa thì sửa cả hai nơi. */
var LOCLOI = {
  chu: function (s, n) {
    s = String(s == null ? '' : s).slice(0, 2000);
    if (/JSON/i.test(s) && !/Dữ liệu không đúng dạng JSON$/.test(s)) return 'Dữ liệu không đúng dạng JSON'; // trình duyệt chép cả một đoạn dữ liệu vào câu báo lỗi này
    return s.replace(/\b[sd]1\.[0-9a-f]{6,}/gi, '[mã]').replace(/\b(AIza|AQ\.)[\w\-.]{6,}/g, '[khoá]')
      .replace(/[\w.+\-]+@[\w\-]+(\.[\w\-]+)+/g, '[email]').replace(/\b(https?|blob|data|file):[^\s)"']+/g, '[địa chỉ]')
      .replace(/"[^"]*"|“[^”]*”|`[^`]*`|'[^'\n]*'/g, function (q) { return /^[\w$.#\-]{1,40}$/.test(q.slice(1, -1)) && !/\d{4}/.test(q) ? q : '"…"'; }) // tên biến, tên hàm thì giữ
      .replace(/[\w+\/=\-]{40,}/g, '[chuỗi dài]').replace(/\d(?:[\d.,\s\-\/]*\d){3,}/g, '#').replace(/\s+/g, ' ').trim().slice(0, n || 300);
  },
  // vị trí trong mã: chỉ lấy tên hàm + tệp + dòng, không lấy câu báo lỗi
  cho: function (st) {
    var out = []; String(st || '').split('\n').forEach(function (l) {
      if (out.length >= 6 || !/^\s*at\s|^[\w$.\/<>]*@/.test(l)) return;
      var p = /([^\/\s(@?#]*)(?:[?#][^\s:)]*)?:(\d+):(\d+)\)?\s*$/.exec(l); if (!p) return;
      var f = /^\s*at\s+(?:async\s+)?(?:new\s+)?([\w$.<>]+)\s/.exec(l) || /^([\w$.]+)@/.exec(l);
      out.push((f ? f[1] + ' ' : '') + (p[1].replace(/[^\w.\-]/g, '').slice(0, 30) || 'trang') + ':' + p[2] + ':' + p[3]);
    }); return out.join(' ← ').slice(0, 400);
  }
};/*END LOCLOI*/
var LOI_SHEET = 'NHẬT KÝ LỖI', LOI_MAX = 500, LOI_HEAD = ['Lần đầu', 'Lần cuối', 'Số lần', 'Ở đâu', 'Bản', 'Loại máy', 'Màn', 'Nội dung lỗi', 'Vị trí trong mã'];
function loiGio_(ms) { var n = Date.now(); ms = +ms || n; if (ms > n + 3e5 || ms < n - 60 * 864e5) ms = n; return Utilities.formatDate(new Date(ms), 'Asia/Ho_Chi_Minh', 'dd/MM/yyyy HH:mm'); }
function loiChu_(s, n) { return String(s == null ? '' : s).replace(/[^\wÀ-ỹ .,·:()\/+\-]/g, '').slice(0, n); }
function loiPut_(L) { // L: [{o: 'App' | 'Máy chủ', g, c: lần đầu / cuối (ms), n, v, m: máy, h: màn, e: nội dung, s: vị trí}] → true khi đã ghi
  var lock = null, co = false;
  try {
    lock = LockService.getDocumentLock ? LockService.getDocumentLock() : null; if (lock) { co = lock.tryLock(5000); if (!co) return false; }
    var ss = SpreadsheetApp.getActive(), sh = ss.getSheetByName(LOI_SHEET), W = LOI_HEAD.length;
    if (!sh) { sh = ss.insertSheet(LOI_SHEET); sh.getRange(1, 1, 1, W).setValues([LOI_HEAD]).setFontWeight('bold'); sh.setFrozenRows(1); }
    var last = Math.max(1, sh.getLastRow()), k = Math.min(60, last - 1), r0 = last - k + 1, cu = k ? sh.getRange(r0, 1, k, W).getValues() : [], them = [], khoa = function (r) { return r.slice(3).join('|'); };
    L.forEach(function (x) {
      var r = [loiGio_(x.g), loiGio_(x.c || x.g), Math.max(1, Math.min(9999, Math.floor(+x.n) || 1)), x.o, loiChu_(x.v, 20), loiChu_(x.m, 90), loiChu_(x.h, 40), LOCLOI.chu(x.e, 300), String(x.s || '').replace(/[^\w$.<>:\- ←]/g, '').slice(0, 400)], q = khoa(r);
      var t = them.filter(function (y) { return khoa(y) === q; })[0]; if (t) { t[1] = r[1]; t[2] += r[2]; return; }
      for (var i = cu.length - 1; i >= 0; i--) if (khoa(cu[i]) === q) { cu[i][2] = (+cu[i][2] || 1) + r[2]; sh.getRange(r0 + i, 2, 1, 2).setValues([["'" + r[1], cu[i][2]]]); return; }
      them.push(r);
    });
    if (them.length) sh.getRange(last + 1, 1, them.length, W).setValues(them.map(function (r) { return r.map(function (v, i) { return i === 2 ? v : "'" + v; }); }));
    var du = last + them.length - 1 - LOI_MAX; if (du > 0) sh.deleteRows(2, du);
    return true;
  } catch (e) { try { Logger.log('Chưa ghi được nhật ký lỗi'); } catch (e2) {} return false; }
  finally { try { if (lock && co) lock.releaseLock(); } catch (e3) {} }
}
// lỗi máy chủ; b = lệnh đang chạy (chỉ lấy tên lệnh, số bản, loại máy, màn đang mở – không lấy nội dung)
function loiMay_(e, b) {
  try {
    b = b || {}; var m = String((e && e.message) || e); [b.token, b.pass, b.vPass, b.key].forEach(function (x) { if (x && String(x).length > 3) m = m.split(String(x)).join('[bỏ]'); });
    var t = e && e.name && e.name !== 'Error' && e.name !== 'Exception' ? e.name + ': ' : '';
    return loiPut_([{ o: 'Máy chủ', v: VER, m: b.may || 'Máy chủ Google', h: b.man || 'Chạy nền', e: '[' + loiChu_(b.action || 'tự chạy', 20) + '] ' + t + LOCLOI.chu(m, 260), s: LOCLOI.cho(e && e.stack) }]);
  } catch (x) { return false; }
}
// app gửi lỗi lên; i = mã từng lỗi, gửi lại vì mất phản hồi thì không đếm hai lần
function errLog_(b) {
  var C = cache_(), L = (Array.isArray(b.list) ? b.list : []).slice(0, 30), moi = L.filter(function (x) { try { return x && typeof x === 'object' && !(C && C.get('er_' + loiChu_(x.i, 30))); } catch (e) { return true; } });
  if (moi.length && !loiPut_(moi.map(function (x) { return { o: 'App', g: x.g, c: x.c, n: x.n, v: x.v, m: x.m, h: x.h, e: x.e, s: x.s }; }))) return { ok: false, error: 'Chưa ghi được' };
  moi.forEach(function (x) { try { if (C) C.put('er_' + loiChu_(x.i, 30), '1', 21600); } catch (e) {} });
  return { ok: true, n: moi.length };
}
function errList_(me) {
  if (me !== 'c') return { ok: false, error: 'Chỉ chủ sổ xem được nhật ký lỗi' };
  var sh = SpreadsheetApp.getActive().getSheetByName(LOI_SHEET), n = sh ? sh.getLastRow() - 1 : 0, k = Math.min(200, n);
  var R = k > 0 ? sh.getRange(n - k + 2, 1, k, LOI_HEAD.length).getValues() : [], g = function (v) { return v instanceof Date ? loiGio_(v.getTime()) : String(v); };
  return { ok: true, so: Math.max(0, n), max: LOI_MAX, list: R.reverse().map(function (r) { return { g: g(r[0]), c: g(r[1]), n: +r[2] || 1, o: String(r[3]), v: g(r[4]), m: String(r[5]), h: String(r[6]), e: String(r[7]), s: String(r[8]) }; }) };
}

// Mã các khoản vừa xoá (600 khoản gần nhất): lần gửi cũ tới muộn không làm khoản đã xoá sống lại
function tomb_() { var o = {}; String(bigGet_('tomb') || '').split(',').forEach(function (x) { if (x) o[x] = 1; }); return o; }
function tombAdd_(ids) { var L = String(bigGet_('tomb') || '').split(',').filter(function (x) { return x && ids.indexOf(x) < 0; }).concat(ids); bigSet_('tomb', L.slice(-600).join(',')); }
function editAll_() { return props_().getProperty('editAll') === '1'; }

/* ---------- Kiểm tra khoản trước khi ghi ---------- */
var VC_ = 'Vợ chồng', NOFLIP_ = { vay: 'cho', cho: 'vay', tra: 'thu', thu: 'tra', tl: 'nl', nl: 'tl' };
function pairId_(id) { id = String(id); return /~$/.test(id) ? id.slice(0, -1) : id + '~'; }
function isVC_(o) { return !!o && o.t === 'no' && String(o.c) === VC_; }
function mirror_(a, b) { return isVC_(a) && isVC_(b) && a.d === b.d && Math.abs(numOf_(a.a)) === Math.abs(numOf_(b.a)) && NOFLIP_[a.v] === b.v && (a.u || 'c') !== (b.u || 'c'); }
function rowErr_(o) {
  if (!o || typeof o !== 'object') return 'Khoản không đọc được';
  if (o.id !== undefined && o.id !== '' && !/^[\w\-]{1,40}~?$/.test(String(o.id))) return 'Mã khoản không đúng';
  if (!isoOk_(o.d)) return 'Ngày không có trên lịch';
  var a = Math.abs(numOf_(o.a)); if (!a) return 'Thiếu số tiền'; if (a > 1e13) return 'Số tiền quá lớn';
  if (['chi', 'thu', 'ck', 'no'].indexOf(o.t) < 0) return 'Loại khoản không đúng';
  if (o.t === 'no' && !NOV[o.v]) return 'Loại vay nợ không đúng';
  if (o.w && o.w !== 'tm' && o.w !== 'nh') return 'Ví không đúng';
  return '';
}
// Thêm khoản. Mỗi phần tử trả một kết quả riêng (res): new = đã ghi, dup = đã có y hệt, err = sai nội dung, conflict = mã đã dùng cho nội dung khác.
// Các dòng cùng nhóm (g, hoặc cặp vợ chồng id / id~) ghi cùng nhau hoặc không ghi dòng nào.
function add_(rows) {
  if (!rows.length) return { ok: true, ids: [], res: [] };
  if (rows.length > 1000) return { ok: false, fix: 1, error: 'Tối đa 1.000 khoản mỗi lần' };
  var sh = sheet_(), tz = tz_(), have = idRows_(sh), by = {}, res = [], tomb = null;
  rows.forEach(function (o, i) {
    var e = rowErr_(o), id = o && o.id ? String(o.id) : newId_(), x = res[i] = { i: i, id: id, st: 'new' };
    if (e) { x.st = 'err'; x.error = e; return; }
    o.id = id; x.row = rowIn_(o); x.out = rowOut_(x.row, tz); x.rv = x.out.rv;
    if (by[id]) { if (by[id].rv === x.rv) { x.st = 'dup'; x.of = by[id]; } else { x.st = by[id].st = 'conflict'; x.error = by[id].error = 'Hai khoản khác nhau trùng mã trong cùng lần gửi'; } return; }
    by[id] = x;
    if (!have[id]) { tomb = tomb || tomb_(); if (tomb[id]) { x.st = 'err'; x.code = 'gone'; x.error = 'Khoản này đã vào sổ rồi bị xoá ở máy khác'; } return; }
    x.raw = sh.getRange(have[id], 1, 1, NCOL).getValues()[0]; var cur = x.old = rowOut_(x.raw, tz);
    if (cur.rv === x.rv) { x.st = 'dup'; return; }
    // was: các nội dung mà CHÍNH máy này đã gửi (hoặc người dùng đã xem và chọn ghi đè). Sổ đúng bằng một trong số đó → là bản sửa của mình, ghi tiếp;
    // khác → máy khác đã sửa, không ghi đè, trả bản hiện có để người dùng chọn.
    var own = (Array.isArray(o.was) ? o.was.slice(0, 12) : []).some(function (w) { return w && !rowErr_(Object.assign({}, w, { id: id })) && rowOut_(rowIn_(Object.assign({}, w, { id: id })), tz).rv === cur.rv; });
    if (own) { x.st = 'upd'; x.row[8] = x.raw[8] || x.row[8]; if (x.raw[9]) x.row[9] = x.raw[9]; if (x.raw[11]) x.row[11] = x.raw[11]; x.out = rowOut_(x.row, tz); x.rv = x.out.rv; return; }
    x.st = 'conflict'; x.error = 'Khoản này vừa được sửa ở máy khác'; x.cur = cur;
  });
  res.forEach(function (x) { // vợ chồng: phải đủ hai vế đối ứng; ngoài ra ai ghi mang tên người đó
    if (!x.out || x.st === 'err') return;
    if (isVC_(x.out)) { var q = by[pairId_(x.id)]; if (!q || !q.out || !mirror_(x.out, q.out)) { x.st = 'err'; x.error = 'Khoản vợ chồng thiếu hoặc lệch vế của người kia'; } }
    else if (x.st === 'new' && x.out.u !== ME_ && rows[x.i].kp && editAll_() && (tomb = tomb || tomb_())[String(rows[x.i].kp)]) x.kp = 1; // Hoàn tác: khoản vừa xoá (kp = mã cũ) giữ đúng tên người ghi
    else if (x.out.u !== ME_ || x.old && x.old.u !== ME_) { x.st = 'err'; x.error = 'Không ghi thay người kia được'; }
  });
  // nhóm nghiệp vụ: cùng g, cặp vợ chồng, hoặc một dòng lẻ
  var G = {}, KS = []; res.forEach(function (x) { var o = rows[x.i], k = o && o.g && !/^L:/.test(o.g) ? 'g:' + o.g : isVC_(o) ? 'p:' + String(x.id).replace(/~$/, '') : 'd:' + x.i; if (!G[k]) { G[k] = []; KS.push(k); } G[k].push(x); });
  var live = function (x) { return x.st === 'new' || x.st === 'upd'; }, base = null;
  KS.forEach(function (k) {
    var L = G[k], b = L.filter(function (x) { return x.st === 'err' || x.st === 'conflict'; })[0];
    if (!b && L.some(function (x) { return live(x) && (x.out.t === 'no' || x.old && x.old.t === 'no'); })) { // kiểm tra nợ trên sổ MỚI NHẤT, trong khoá
      if (!base) base = rowsScan_(false) || rowsScan_(true);
      var M = {}; L.forEach(function (x) { if (live(x)) M[x.id] = x; });
      var aft = base.map(function (r) { var m = M[r.id]; return m ? m.out : r; }).concat(L.filter(function (x) { return x.st === 'new'; }).map(function (x) { return x.out; })), tc = [];
      L.forEach(function (x) { if (live(x)) { tc.push(x.out); if (x.old) tc.push(x.old); } });
      var no = NOQT.check(base, aft, tc);
      if (no) { L.forEach(function (x) { if (live(x)) { x.st = 'err'; x.code = 'no'; x.left = no.left; x.error = no.msg; } }); return; }
      base = aft;
    }
    if (b) L.forEach(function (x) { if (live(x) || x.st === 'dup' && x.of) { x.st = 'err'; x.code = 'kem'; x.error = 'Chưa ghi vì khoản đi kèm bị lỗi: ' + b.error; } });
  });
  res.forEach(function (x) { if (x.of && !/^(new|dup|upd)$/.test(x.of.st)) { x.st = x.of.st; x.error = x.of.error; } });
  var put = res.filter(function (x) { return x.st === 'new'; }), ups = res.filter(function (x) { return x.st === 'upd'; });
  var ghi = function () { // sửa tại chỗ trước, thêm mới sau cùng trong một lần ghi liền khối
    ups.forEach(function (x) { putRows_(sh, have[x.id], [x.row]); });
    if (put.length) putRows_(sh, sh.getLastRow() + 1, put.map(function (x) { return x.row; }));
  };
  if (ups.length + (put.length ? 1 : 0) > 1) walRun_('mix', ups.map(function (x) { return [x.id, x.raw, x.row]; }).concat(put.map(function (x) { return [x.id, null, x.row]; })), ghi); else ghi();
  var kp = put.filter(function (x) { return x.kp; }); if (kp.length) logE_('Khôi phục khoản đã xoá', kp.map(function (x) { return [x.out, x.out]; }));
  if (ups.length) logE_('Sửa (gửi lại từ hàng chờ)', ups.map(function (x) { return [x.old, x.out]; }));
  var bad = res.filter(function (x) { return x.st === 'err' || x.st === 'conflict'; });
  var r = { ok: !bad.length, ids: res.filter(function (x) { return /^(new|dup|upd)$/.test(x.st); }).map(function (x) { return x.id; }),
    res: res.map(function (x) { var o = { i: x.i, id: x.id, st: x.st, rv: x.rv }; ['error', 'cur', 'code', 'left'].forEach(function (k) { if (x[k] !== undefined) o[k] = x[k]; }); return o; }) };
  if (bad.length) r.error = bad.length + ' khoản chưa ghi được: ' + bad[0].error;
  return r;
}

function update_(o) {
  var r = updMany_([o]);
  if (r.ok) r.rv = r.rvs[o.id];
  return r;
}

// Sửa một hoặc nhiều khoản: kiểm tra ĐỦ mọi dòng rồi mới ghi – thiếu một dòng, sai một dòng, hay một dòng vừa bị máy khác đổi thì không ghi dòng nào.
function updMany_(list) {
  if (!list.length) return { ok: true, n: 0, rvs: {} };
  var sh = sheet_(), tz = tz_(), n = sh.getLastRow() - 1, all = n > 0 ? sh.getRange(2, 1, n, NCOL).getValues() : [], at = {}, put = {}, miss = [], conf = [], err = '';
  for (var i = 0; i < all.length; i++) if (all[i][0]) at[String(all[i][0])] = i;
  var inL = {}; list.forEach(function (o) { inL[String(o.id)] = o; });
  list.forEach(function (o) {
    var i = at[String(o.id)]; if (i === undefined) { miss.push(o.id); return; }
    var old = all[i], cur = rowOut_(old, tz), e = rowErr_(Object.assign({}, o, { id: '' }));
    if (e) { // dòng cũ gõ tay trong Sheet thiếu ngày / tiền: vẫn cho đổi tên mục, giữ nguyên các ô khác
      if (String(o.d || '') === cur.d && Math.abs(numOf_(o.a)) === cur.a && String(o.n || '') === cur.n && o.t === cur.t && o.c !== cur.c) { var v0 = old.slice(); v0[3] = String(o.c || '').slice(0, 60); put[i] = { v: v0, old: old, cur: cur, nw: rowOut_(v0, tz) }; }
      else err = err || e;
      return;
    }
    var v = rowIn_(o);
    v[8] = old[8] || v[8]; if (old[9]) v[9] = old[9]; if (old[11]) v[11] = old[11]; if (o.g === undefined) v[14] = old[14]; if (o.l === undefined) v[15] = old[15]; // giữ nguồn ban đầu, thời gian nhập, người ghi, nhóm (lúc sửa nằm ở NHẬT KÝ SỬA)
    if (o.rv && o.rv !== cur.rv) { conf.push(cur); return; }
    var nw = rowOut_(v, tz), nc = Object.assign({}, nw, { c: cur.c }), only = cur.t !== 'no' && nw.t !== 'no' && rvOf_(nc) === cur.rv; // chỉ đổi tên mục (sửa danh mục) thì ai cũng được
    if (isVC_(cur) || isVC_(nw)) {
      var pid = pairId_(o.id), pi = at[pid];
      if (pi !== undefined && !only && (cur.d !== nw.d || cur.a !== nw.a || cur.v !== nw.v || isVC_(cur) !== isVC_(nw)) && !(inL[pid] && mirror_(nw, inL[pid]) || !isVC_(nw) && inL[pid])) { err = err || 'Khoản vợ chồng phải sửa đủ cả hai vế'; return; }
      if (pi === undefined && !only) { err = err || 'Khoản này thiếu vế của người kia. Xoá rồi ghi lại.'; return; }
    } else if (cur.u !== ME_ && !only && !editAll_()) { err = err || 'Khoản này do ' + users_()[cur.u] + ' ghi, chỉ người ghi mới sửa được'; return; }
    put[i] = { v: v, old: old, cur: cur, nw: nw };
  });
  if (miss.length) return { ok: false, stale: true, miss: miss, error: miss.length + ' khoản không còn trong sổ (có thể đã bị xoá ở máy khác). Chưa sửa khoản nào.' };
  if (conf.length) return { ok: false, conflict: true, cur: conf[0], rows: conf, error: 'Khoản này vừa được sửa ở máy khác. Chưa ghi đè.' };
  if (err) return { ok: false, error: err };
  if (Object.keys(put).some(function (i) { return put[i].cur.t === 'no' || put[i].nw.t === 'no'; })) { // sổ nợ: thử thay đổi trên bản sao rồi mới ghi
    var B0 = all.filter(function (r) { return r[1] !== '' || r[4] !== ''; }).map(function (r) { return rowOut_(r, tz); }), N = {}, tc = [];
    Object.keys(put).forEach(function (i) { N[put[i].cur.id] = put[i].nw; tc.push(put[i].cur, put[i].nw); });
    var no = NOQT.check(B0, B0.map(function (r) { return N[r.id] || r; }), tc); if (no) return { ok: false, stale: true, code: 'no', left: no.left, error: no.msg };
  }
  var ks = Object.keys(put).map(Number).sort(function (a, b) { return a - b; }), runs = [], rvs = {};
  for (var k = 0; k < ks.length; k++) { if (k && ks[k] === ks[k - 1] + 1) runs[runs.length - 1].push(ks[k]); else runs.push([ks[k]]); }
  var go = function () { runs.forEach(function (R) { putRows_(sh, R[0] + 2, R.map(function (x) { return put[x].v; })); }); };
  if (runs.length > 1) walRun_('upd', ks.map(function (x) { return [String(all[x][0]), put[x].old, put[x].v]; }), go); else go();
  logE_('Sửa', ks.map(function (x) { return [put[x].cur, put[x].nw]; }));
  ks.forEach(function (x) { rvs[String(all[x][0])] = put[x].nw.rv; });
  return { ok: true, n: ks.length, rvs: rvs };
}

// Xoá: dòng đã mất sẵn coi như xoá xong (gone). Khoản vợ chồng phải xoá đủ hai vế.
function del_(ids, rvs) {
  var sh = sheet_(), tz = tz_(), map = idRows_(sh), rs = [], gone = [], err = '', conf = null, olds = {};
  ids = ids.map(String).filter(function (x, i, a) { return a.indexOf(x) === i; });
  ids.forEach(function (id) {
    var r = map[id]; if (!r) { gone.push(id); return; }
    var raw = sh.getRange(r, 1, 1, NCOL).getValues()[0], cur = rowOut_(raw, tz);
    if (rvs && rvs[id] && rvs[id] !== cur.rv) { conf = conf || cur; return; }
    if (isVC_(cur)) { if (map[pairId_(id)] && ids.indexOf(pairId_(id)) < 0) { err = err || 'Khoản vợ chồng phải xoá đủ cả hai vế'; return; } }
    else if (cur.u !== ME_ && !editAll_()) { err = err || 'Khoản này do ' + users_()[cur.u] + ' ghi, chỉ người ghi mới xoá được'; return; }
    rs.push(r); olds[r] = [raw, cur];
  });
  if (conf) return { ok: false, conflict: true, cur: conf, error: 'Khoản này vừa được sửa ở máy khác. Chưa xoá.' };
  if (err) return { ok: false, error: err };
  var del = rs.map(function (r) { return olds[r][1]; });
  if (del.some(function (x) { return x.t === 'no'; })) {
    var B0 = rowsScan_(false) || rowsScan_(true), D = {}; del.forEach(function (x) { D[x.id] = 1; });
    var no = NOQT.check(B0, B0.filter(function (r) { return !D[r.id]; }), del); if (no) return { ok: false, stale: true, code: 'no', left: no.left, error: no.msg };
  }
  rs.sort(function (a, b) { return b - a; });
  var runs = []; rs.forEach(function (r) { var l = runs[runs.length - 1]; if (l && l[l.length - 1] === r + 1) l.push(r); else runs.push([r]); });
  var go = function () { runs.forEach(function (R) { sh.deleteRows(R[R.length - 1], R.length); }); };
  if (runs.length > 1) walRun_('del', rs.map(function (r) { return [String(olds[r][0][0]), olds[r][0], null]; }), go); else go();
  if (rs.length) logE_('Xoá', rs.map(function (r) { return [olds[r][1], null]; }));
  tombAdd_(ids);
  return { ok: true, n: rs.length, gone: gone };
}

/* ---------- Thương hiệu → mục (sổ tay chung với app; sửa trong brands.py) ---------- */
/*BRANDS*/var BRANDS = [["xe", "Grab / Xanh SM (MoMo)", "tai momo ho chi minh|momo ho chi minh|online mobile services?|\\bm ?service\\b"], ["an", "GrabFood", "grab ?food"], ["an", "ShopeeFood", "shopee ?food|now vn|foody"], ["an", "GoFood", "go ?food"], ["an", "Baemin", "baemin"], ["an", "beFood", "\\bbe ?food"], ["cafe", "Starbucks", "starbucks?"], ["cafe", "Highlands Coffee", "highlands?"], ["cafe", "Phúc Long", "phuc ?long"], ["cafe", "Phê La", "\\bphe ?la\\b"], ["cafe", "Gong Cha", "gong ?cha"], ["cafe", "The Coffee House", "the ?coffee ?house|\\btch\\b"], ["cafe", "Trung Nguyên", "trung ?nguyen"], ["cafe", "Cộng Cà Phê", "\\bcong ca ?phe|\\bcong cafe"], ["cafe", "Katinat", "katinat"], ["cafe", "Cheese Coffee", "cheese ?coffee"], ["cafe", "Aha Cafe", "\\baha ?caf"], ["cafe", "Passio", "passio"], ["cafe", "Tocotoco", "toco ?toco"], ["cafe", "Koi Thé", "\\bkoi ?the\\b"], ["cafe", "Mixue", "mixue"], ["cafe", "Ding Tea", "ding ?tea"], ["cafe", "Bobapop", "boba ?pop"], ["cafe", "Royaltea", "royal ?tea"], ["cafe", "Tiger Sugar", "tiger ?sugar"], ["cafe", "Feeling Tea", "feeling ?tea"], ["cafe", "Laha", "\\blaha\\b"], ["cafe", "Napoli Coffee", "napoli"], ["cafe", "Café Amazon", "caf\\w* ?amazon"], ["cafe", "% Arabica", "arabica"], ["cafe", "Runam", "\\brunam"], ["cafe", "Milano Coffee", "milano ?coff"], ["cafe", "Urban Station", "urban ?station"], ["cafe", "Bamos Coffee", "bamos"], ["cafe", "Long Coffee", "\\blong ?coffee"], ["cafe", "Ông Bầu", "\\bong ?bau\\b"], ["cafe", "Phindeli", "phindeli"], ["cafe", "Chagee", "chagee"], ["cafe", "Hey Tea", "hey ?tea"], ["cafe", "Sharetea", "share ?tea"], ["cafe", "Cà phê Muối", "ca ?phe muoi"], ["cafe", "The Alley", "the ?alley"], ["cafe", "Bluebottle", "blue ?bottle"], ["cafe", "Tim Hortons", "tim ?hortons"], ["cafe", "Luckin Coffee", "luckin"], ["an", "Pizza 4P's", "pizza ?4 ?p|\\b4p ?s\\b"], ["an", "Gogi House", "gogi"], ["an", "King BBQ", "king ?bbq"], ["an", "Meat Plus", "meat ?plus"], ["an", "Kichi Kichi", "kichi"], ["an", "Manwah", "manwah"], ["an", "Hotpot Story", "hot ?pot ?story"], ["an", "Sumo BBQ", "sumo"], ["an", "Pizza Hut", "pizza ?hut"], ["an", "Domino's", "domino"], ["an", "The Pizza Company", "pizza ?company"], ["an", "KFC", "\\bkfc\\b"], ["an", "McDonald's", "mc ?donald|\\bmcd\\b"], ["an", "Lotteria", "lotteria"], ["an", "Jollibee", "jollibee"], ["an", "Burger King", "burger ?king"], ["an", "Texas Chicken", "texas ?chicken"], ["an", "Popeyes", "popeyes"], ["an", "Phở 24", "\\bpho ?24"], ["an", "Phở Thìn", "pho ?thin"], ["an", "Haidilao", "haidilao|hai di lao"], ["an", "Ashima", "ashima"], ["an", "iSushi", "\\bi ?sushi"], ["an", "Sushi Hokkaido", "hokkaido"], ["an", "Tokyo Deli", "tokyo ?deli"], ["an", "Marukame Udon", "marukame"], ["an", "Yoshinoya", "yoshinoya"], ["an", "San Fu Lou", "san ?fu ?lou"], ["an", "Dookki", "dookki"], ["an", "Paris Baguette", "paris ?baguette"], ["an", "Tous les Jours", "tous ?les ?jours"], ["an", "ABC Bakery", "abc ?bakery"], ["an", "Wrap & Roll", "wrap ?roll"], ["an", "Lẩu Phan", "lau ?phan"], ["an", "Thái Express", "thai ?express"], ["an", "Vuvuzela", "vuvuzela"], ["an", "Al Fresco", "al ?fresco"], ["an", "Seoul Garden", "seoul ?garden"], ["an", "GoGi Steak", "gogi ?steak"], ["an", "Cơm Tấm Phúc Lộc Thọ", "phuc ?loc ?tho"], ["an", "Bánh mì Huỳnh Hoa", "huynh ?hoa"], ["an", "Phở Hòa", "pho ?hoa\\b"], ["an", "Bún chả Hương Liên", "huong ?lien"], ["an", "Chang Kang Kung", "chang ?kang"], ["an", "Ka Ka Hotpot", "\\bkaka|ka ka"], ["an", "Golden Gate", "golden ?gate"], ["an", "Món Huế", "mon ?hue"], ["an", "Ngon Villa", "ngon ?villa|quan ?an ?ngon"], ["an", "Subway", "\\bsubway\\b"], ["an", "Gà Rán Otoké", "otoke"], ["an", "Nhà hàng", "\\bnha hang\\b|\\brestaurant\\b|\\bbuffet\\b|\\bbbq\\b|\\bquan an\\b"], ["cho", "WinMart", "win ?mart|vinmart"], ["cho", "Co.opmart", "co ?op ?mart|coopmart|co ?op ?food|coop ?xtra"], ["cho", "Bách Hóa Xanh", "bach ?hoa ?xanh|\\bbhx\\b"], ["cho", "GO!", "\\bbig ?c\\b|\\bgo ?mall|\\bgo !|tops ?market"], ["cho", "Lotte Mart", "lotte ?mart"], ["cho", "AEON", "\\baeon\\b"], ["cho", "Emart", "\\be ?mart\\b"], ["cho", "MM Mega Market", "mega ?market"], ["cho", "Circle K", "circle ?k"], ["cho", "FamilyMart", "family ?mart"], ["cho", "GS25", "\\bgs ?25"], ["cho", "7-Eleven", "7 ?eleven"], ["cho", "Ministop", "ministop"], ["cho", "Kingfoodmart", "king ?food"], ["cho", "Satra", "satra"], ["cho", "Hapro", "hapro"], ["cho", "Farmers Market", "farmers ?market"], ["cho", "Chợ", "^cho\\b|\\bcho dan\\b"], ["xe", "Petrolimex", "petrolimex|\\bplx\\b"], ["xe", "PV Oil", "pv ?oil"], ["xe", "Grab", "\\bgrab\\b"], ["xe", "Xanh SM", "xanh ?sm|\\bgsm\\b"], ["xe", "Be", "\\bbe ?(bike|car|group)\\b"], ["xe", "Gojek", "gojek"], ["xe", "Mai Linh", "mai ?linh"], ["xe", "Vinasun", "vinasun"], ["xe", "Vietjet Air", "vietjet"], ["xe", "Vietnam Airlines", "vietnam ?airlines"], ["xe", "Bamboo Airways", "bamboo ?air"], ["xe", "VETC", "\\bvetc\\b"], ["xe", "ePass", "\\bepass\\b"], ["xe", "Vinfast", "vinfast"], ["xe", "Gửi xe", "gui ?xe|parking|bai do xe"], ["dien", "EVN", "\\bevn\\b|dien ?luc"], ["dien", "Nước sạch", "cap ?nuoc|nuoc ?sach|kinh ?doanh ?nuoc"], ["dien", "Viettel", "viettel"], ["dien", "VNPT", "\\bvnpt\\b|vinaphone"], ["dien", "FPT Telecom", "fpt ?telecom"], ["dien", "MobiFone", "mobifone"], ["dien", "K+", "\\bk\\+|kplus"], ["dien", "VTVcab", "vtv ?cab"], ["kham", "Long Châu", "long ?chau"], ["kham", "Pharmacity", "pharmacity"], ["kham", "An Khang", "nha ?thuoc ?an ?khang|an ?khang ?pharma"], ["kham", "Medicare", "medicare"], ["kham", "Vinmec", "vinmec"], ["kham", "Bệnh viện", "benh ?vien|phong ?kham|nha ?khoa|nha ?thuoc|hospital|clinic"], ["shop", "Uniqlo", "uniqlo"], ["shop", "Zara", "\\bzara\\b"], ["shop", "H&M", "\\bh m\\b"], ["shop", "Shopee", "shopee"], ["shop", "Lazada", "lazada"], ["shop", "Tiki", "\\btiki\\b"], ["shop", "TikTok Shop", "tiktok"], ["shop", "Canifa", "canifa"], ["shop", "Routine", "routine"], ["shop", "Coolmate", "coolmate"], ["shop", "IVY moda", "ivy ?moda"], ["shop", "Nike", "\\bnike\\b"], ["shop", "Adidas", "adidas"], ["shop", "Owen", "\\bowen\\b"], ["shop", "Aristino", "aristino"], ["shop", "Juno", "\\bjuno\\b"], ["shop", "Biti's", "\\bbiti"], ["shop", "Hasaki", "hasaki"], ["shop", "Guardian", "guardian"], ["nha", "Điện Máy Xanh", "dien ?may ?xanh"], ["nha", "Thế Giới Di Động", "the ?gioi ?di ?dong|\\btgdd\\b"], ["nha", "IKEA", "\\bikea\\b"], ["nha", "MR DIY", "mr ?diy"], ["nha", "Miniso", "miniso"], ["nha", "Daiso", "daiso"], ["nha", "Nguyễn Kim", "nguyen ?kim"], ["nha", "FPT Shop", "fpt ?shop"], ["nha", "CellphoneS", "cellphone ?s"], ["nha", "Hoà Phát", "hoa ?phat"], ["vui", "CGV", "\\bcgv\\b"], ["vui", "Lotte Cinema", "lotte ?cinema"], ["vui", "Galaxy Cinema", "galaxy ?cine"], ["vui", "BHD Star", "\\bbhd\\b"], ["vui", "Beta Cinemas", "beta ?cine"], ["vui", "Netflix", "netflix"], ["vui", "Spotify", "spotify"], ["vui", "YouTube", "youtube"], ["vui", "VinWonders", "vinwonders|vinpearl"], ["vui", "Sun World", "sun ?world"], ["vui", "Agoda", "agoda"], ["vui", "Booking.com", "booking ?com"], ["vui", "Traveloka", "traveloka"], ["vui", "Airbnb", "airbnb"], ["vui", "Klook", "klook"], ["hoc", "Fahasa", "fahasa"], ["hoc", "Kids Plaza", "kids ?plaza"], ["hoc", "Con Cưng", "con ?cung"], ["hoc", "Bibo Mart", "bibo ?mart"], ["hoc", "Học phí", "hoc ?phi|truong ?(mam non|tieu hoc|thcs|thpt)"]];/*END BRANDS*/
var KIND_RX = { cafe: /ca phe|cafe|coffee|tra sua|do uong/, an: /an uong|nha hang|an ngoai/, cho: /\bcho\b|sieu thi|thuc pham/, xe: /xang|di lai|\bxe\b/,
  dien: /dien|nuoc|internet|vien thong/, kham: /suc khoe|thuoc|y te/, shop: /mua sam|quan ao|thoi trang/, nha: /nha cua|do dung|gia dung/, vui: /giai tri|du lich/, hoc: /con cai|hoc/ };
var _brx = null;
function normVN_(s) {
  return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/[^a-z0-9+&]+/g, ' ').replace(/&/g, ' ').trim();
}
// Nơi là nền tảng nhiều dịch vụ (Grab, Be, Shopee, Lazada, Tiki…): nội dung cụ thể hơn thì theo nội dung
// ("Đặt món ăn qua Grab" là ăn uống, "Mua bỉm và đồ ăn" qua Grab là đi chợ – không phải đi xe).
var PLAT_RX_ = /^(Grab|Be|Xanh SM|Shopee|Lazada|Tiki)$/, NOT_RIDE_RX_ = /\b(do an|mon an|dat mon|food|bim|sua|mua|giao hang|ship|mart|thuc pham)\b/;
function brandPick_(p, n) {
  var bp = brandOf_(p), bn = brandOf_(n);
  if (bp && PLAT_RX_.test(bp.n)) { if (bn && bn.n !== bp.n) return bn; if (bp.k === 'xe' && NOT_RIDE_RX_.test(normVN_(n))) return null; }
  return bp || bn;
}
function brandOf_(txt) {
  var t = normVN_(txt); if (!t) return null;
  if (!_brx) _brx = BRANDS.map(function (b) { return [b[0], b[1], new RegExp(b[2])]; });
  for (var i = 0; i < _brx.length; i++) if (_brx[i][2].test(t)) return { k: _brx[i][0], n: _brx[i][1] };
  return null;
}
// mục hợp loại quán – xét cả mục con (vd "Ăn uống / Cafe-trà sữa")
function catFor_(kind, chi) {
  var ok = chi.filter(function (c) { return !/dau tu/.test(normVN_(c.split(' / ')[0])); }), best = '', bs = 0;
  var tryK = function (k) {
    ok.forEach(function (c) {
      var p = c.split(' / '), g = normVN_(p[0]), sc = p[1] ? normVN_(p.slice(1).join(' ')) : '', v = 0;
      if (sc && KIND_RX[k].test(sc)) v = 3; else if (!sc && KIND_RX[k].test(g)) v = 2; else if (sc && k !== 'cafe' && KIND_RX[k].test(g)) v = 1;
      if (v > bs) { bs = v; best = c; }
    });
  };
  tryK(kind); if (!best && kind === 'cafe') tryK('an');
  return best;
}
// bỏ mã giao dịch / mã đơn (chuỗi in hoa lẫn số dài ≥ 6) khỏi nội dung
function cleanTxt_(s) {
  return String(s || '').replace(/\b(?=[A-Z0-9]*\d)(?=[A-Z0-9]*[A-Z])[A-Z0-9]{6,}\b/g, ' ').replace(/\b\d{8,}\b/g, ' ').replace(/\s{2,}/g, ' ').replace(/^[\s\-–:,.]+|[\s\-–:,.]+$/g, '').trim();
}
var KIND_LBL = { cafe: 'Cà phê', an: 'Ăn uống' };
// mục anh đã dùng cho từng nơi mua (học từ sổ – kể cả khi anh sửa tay)
function placeHistory_() {
  var sh = sheet_(), n = sh.getLastRow() - 1, map = {};
  if (n <= 0) return map;
  // dùng sổ đang có trong bộ nhớ đệm (app vừa tải) thay vì đọc lại cả Sheet
  (rowsCached_(gen_() + ':' + (n + 1)) || rowsScan_(false) || []).forEach(function (r) {
    if (!r.p || r.t !== 'chi') return;
    var b = brandPick_(r.p, r.n), key = b ? 'b:' + b.n : 'p:' + normVN_(r.p);
    var o = map[key] || (map[key] = {}); o[r.c] = (o[r.c] || 0) + 1;
  });
  return map;
}
// nh = app mới tự tra "các lần trước" trên sổ có sẵn trong máy → máy chủ khỏi mở Sheet, trả lời nhanh hơn
function smartCat_(items, cats, nh) {
  var hist = null;
  items.forEach(function (it) {
    it.n = cleanTxt_(it.n); it.p = cleanTxt_(it.p);
    if (it.t !== 'chi') return;
    var b = brandPick_(it.p, it.n);
    if (b && !/^(Nhà hàng|Chợ|Bệnh viện|Học phí|Gửi xe|Nước sạch)$/.test(b.n) && (!it.p || normVN_(it.p) === normVN_(b.n) || it.p === it.p.toUpperCase())) it.p = b.n;
    if (!it.n || normVN_(it.n) === normVN_(it.p)) it.n = (b && KIND_LBL[b.k] ? KIND_LBL[b.k] + ' ' : '') + (it.p || '');
    if (b && /MoMo\)$/.test(b.n)) it.n = 'Đi xe Grab / Xanh SM (trả qua MoMo)'; // thẻ "TAI MOMO HO CHI MINH" = đi xe trả qua MoMo
    else if (/\b(gd|appcode|so the|ma gd)\b/.test(normVN_(it.n)) || /^[A-Z0-9 .\/:-]{20,}$/.test(it.n || '')) it.n = it.p ? 'Thanh toán tại ' + it.p : it.n;
    if (!hist) hist = nh ? {} : placeHistory_();
    var key = b ? 'b:' + b.n : 'p:' + normVN_(it.p), h = it.p && hist[key], best = '';
    if (h) Object.keys(h).forEach(function (c) { if (cats.chi.indexOf(c) >= 0 && (!best || h[c] > h[best])) best = c; });
    if (best) { it.c = best; it.why = 'theo các lần trước ở ' + it.p; return; }
    if (b) { var c = catFor_(b.k, cats.chi); if (c) { it.c = c; it.why = 'theo tên quán'; } }
  });
  return items;
}

/* ---------- Đọc bill bằng Gemini ---------- */
function modelsFetch_(key) {
  var res;
  try {
    res = UrlFetchApp.fetch(GEM_BASE + 'models?pageSize=200', { headers: { 'x-goog-api-key': key }, muteHttpExceptions: true });
  } catch (e) {
    return { ok: false, error: 'Không kết nối được Gemini: ' + e.message };
  }
  var code = res.getResponseCode();
  if (code === 400 || code === 401 || code === 403) return { ok: false, error: 'Khoá Gemini không đúng hoặc chưa bật (mã ' + code + ')' };
  if (code !== 200) return { ok: false, error: 'Gemini báo lỗi ' + code };
  var list = [];
  try {
    (JSON.parse(res.getContentText()).models || []).forEach(function (m) {
      var name = String(m.name || '').replace(/^models\//, '');
      var gm = m.supportedGenerationMethods || [];
      if (gm.indexOf('generateContent') < 0) return;
      if (!/^gemini-/.test(name) || !/flash/.test(name)) return;
      if (/image|tts|audio|live|embed|thinking|exp|learnlm|robotics|computer|native/.test(name)) return;
      list.push(name);
    });
  } catch (e) {}
  list.sort(function (a, b) { return modelScore_(b) - modelScore_(a); });
  return { ok: true, list: list.slice(0, 6) };
}

function modelScore_(n) {
  var v = n.match(/gemini-(\d+)(?:\.(\d+))?/), s = 0;
  if (v) s = (+v[1]) * 100 + (+(v[2] || 0)) * 10;
  if (/latest/.test(n)) s = 5000;          // bí danh ổn định, luôn trỏ bản mới
  if (/preview/.test(n)) s -= 300;
  if (/lite/.test(n)) s -= 50;
  if (/-\d{3}$|\d{2}-\d{2}/.test(n)) s -= 5; // bản đóng băng theo ngày
  return s;
}

// mode 'fast': Flash-Lite trước (nhanh, ~500 lượt/ngày); 'accurate': Flash trước
// thử tối đa 3 model: 2 model đầu + model Flash (không Lite) đầu tiên nếu chưa có – để không chờ quá lâu
function trim3_(L) { var out = L.slice(0, 2), f = L.filter(function (m) { return !/lite/.test(m); })[0]; if (f && out.indexOf(f) < 0) out.push(f); else if (L[2] && out.length < 3) out.push(L[2]); return out; }
function models_(key, mode) {
  var P = props_(), list = [];
  var pick = P.getProperty('gemModel');
  if (pick) list.push(pick);
  var raw = P.getProperty('gemModels'), c = null;
  try { c = JSON.parse(raw || 'null'); } catch (e) {}
  if (!c || Date.now() - c.t > 7 * 864e5) {
    var m = modelsFetch_(key);
    if (m.ok) { c = { t: Date.now(), list: m.list }; P.setProperty('gemModels', JSON.stringify(c)); }
  }
  (c && c.list || []).concat(GEM_FALLBACK).forEach(function (n) { if (list.indexOf(n) < 0) list.push(n); });
  if (mode !== 'accurate' && !pick) {
    var lite = list.filter(function (n) { return /lite/.test(n); }), full = list.filter(function (n) { return !/lite/.test(n); });
    list = lite.concat(full);
  }
  return list.slice(0, 6);
}

// cấu hình "suy nghĩ" ít nhất mà model chấp nhận (lv = 0, 1, 2…; undefined = hết cách)
function thinkCfg_(m, lv) {
  if (/gemini-1\.|gemini-2\.0/.test(m)) return [null][lv];
  if (/gemini-2\./.test(m)) return [{ thinkingBudget: 0 }, null][lv];
  return [{ thinkingLevel: 'minimal' }, { thinkingLevel: 'low' }, null][lv];
}
function cache_() { try { return CacheService.getScriptCache(); } catch (e) { return null; } }

function billPrompt_(cats, today) {
  return [
    'Bạn đọc ảnh hoá đơn / biên lai / ảnh chụp màn hình chuyển khoản của một gia đình Việt Nam và ghi vào sổ thu chi.',
    'Hôm nay là ' + today + ' (năm-tháng-ngày).',
    'Chỉ trả về MỘT đối tượng JSON, không thêm chữ nào khác, theo mẫu:',
    '{"loaiAnh":"sieu_thi|cua_hang|nha_hang|chuyen_khoan|dien_nuoc|khac|khong_phai_bill",',
    ' "giaoDich":[{"loai":"chi|thu|rut_tien|nop_tien","ngay":"YYYY-MM-DD","tien":235000,"noi":"tên cửa hàng / nhà cung cấp / người nhận hoặc người chuyển",',
    '   "noidung":"mô tả ngắn gọn, tối đa 60 ký tự","muc":"một mục trong danh sách","nguon":"tien_mat|ngan_hang","mon":[["tên món",2,64000]]}],',
    ' "ghichu":"lưu ý ngắn nếu có chỗ không chắc"}',
    'Viết JSON liền một dòng, không xuống dòng, không thụt lề (để trả lời nhanh).',
    'Quy tắc:',
    '- Hoá đơn siêu thị, cửa hàng, nhà hàng, cà phê: 1 giao dịch "chi". "tien" = số TỔNG CẦN THANH TOÁN cuối cùng (đã trừ giảm giá, đã gồm VAT/phí phục vụ). KHÔNG lấy tiền khách đưa, tiền thối lại, tiền trước giảm giá. "mon" liệt kê các món (tối đa 12 món đầu), mỗi món là một mảng [tên món tối đa 30 ký tự, số lượng, thành tiền của dòng đó].',
    '- Biên lai / ảnh chụp chuyển khoản: tiền chuyển đi là "chi" (noi = tên người nhận, noidung = nội dung chuyển khoản); tiền nhận vào (+, "nhận tiền", "ghi có") là "thu" (noi = người chuyển). "mon" để []. Ảnh lịch sử có nhiều giao dịch thì mỗi giao dịch là một phần tử trong "giaoDich".',
    '- Ảnh CHUYỂN KHOẢN / giao dịch ngân hàng (Techcombank, Vietcombank, MB…): luôn ghi đủ "tien" và "noidung" kể cả khi không biết là quán gì. "noi" = tên cửa hàng sau chữ "TAI" trong lời nhắn (vd "GD THE ... TAI OHMEE ..." → "OHMEE"), nếu không có thì là tên người / đơn vị nhận. "noidung" là lời nhắn đã bỏ số thẻ, APPCODE, mã giao dịch, viết gọn có dấu (vd "Thanh toán tại OHMEE"; chuyển cho người: "Chuyển tiền cho Phan Thị Thu"). Không rõ mục thì "muc" là mục khác.',
    '- Lời nhắn có "TAI MOMO HO CHI MINH", hoặc người nhận là ONLINE MOBILE SERVICES JOINT STOCK COMPANY (công ty ví MoMo), đều là tiền đi xe Grab / Xanh SM trả qua MoMo: "noi":"Grab / Xanh SM (MoMo)", "noidung":"Đi xe Grab / Xanh SM (trả qua MoMo)", "muc" = mục đi lại / xăng xe.',
    '- Biên lai / tin nhắn RÚT TIỀN MẶT (ATM, rút tại quầy) → "loai":"rut_tien" (tiền từ ngân hàng sang tiền mặt, không phải chi). NỘP tiền mặt vào tài khoản → "loai":"nop_tien". "muc" để "".',
    '- Ảnh chỉ chụp phần cuối của hoá đơn dài (chỉ thấy tổng tiền) vẫn ghi 1 giao dịch "chi" với tổng đó; tên quán, ngày lấy nếu thấy ở phần cuối (dòng cảm ơn, địa chỉ, giờ in), không thấy thì để ""; "mon" để [].',
    '- Hoá đơn tiền điện, nước, internet, truyền hình, điện thoại: "chi", noidung ghi rõ loại và kỳ, vd "Tiền điện kỳ T10/2026"; tien = tổng tiền phải trả.',
    '- "nguon": chỉ ghi "tien_mat" khi bill cho thấy rõ trả tiền mặt ("Tiền mặt", "Cash", "TM", có "tiền khách đưa" / "tiền thối lại"). Mọi trường hợp khác (chuyển khoản, quét QR, thẻ, ví điện tử, hoặc không ghi cách trả) → "ngan_hang".',
    '- Số tiền Việt Nam: dấu chấm hoặc dấu phẩy là phân cách hàng nghìn ("235.000" = 235000, "1,250,000" = 1250000); "235K" hoặc "235k" = 235000. "tien" là số nguyên dương, không có dấu.',
    '- Ngày theo kiểu Việt Nam ngày/tháng/năm ("05/11/2026" = 2026-11-05). Không có năm thì dùng năm hiện tại (nếu ra ngày ở tương lai thì lấy năm trước). Không thấy ngày thì để "".',
    '- Mục chi (chọn đúng một, viết y hệt cả phần trước và sau dấu "/"): ' + cats.chi.join(' | '),
    '- Mục thu (chọn đúng một, viết y hệt): ' + cats.thu.join(' | '),
    '- Gợi ý: siêu thị / chợ / đồ ăn mang về nấu → mục gần "Đi chợ – siêu thị"; nhà hàng, quán ăn, cà phê, trà sữa → "Ăn uống"; xăng, gửi xe, taxi, Grab → "Xăng xe – đi lại"; thuốc, khám bệnh → "Sức khoẻ"; học phí, sách vở, đồ trẻ em → "Con cái – học hành"; đám cưới, đám hiếu, biếu → "Hiếu hỉ – biếu tặng". Không chắc thì chọn mục "khác".',
    '- Đầu tư (dùng mục có chữ "đầu tư" nếu danh sách có): chuyển tiền mua đất, đặt cọc nhà → Nhà đất; góp vốn, chuyển tiền dự án → Dự án; nạp tiền tài khoản chứng khoán, mua cổ phiếu → Chứng khoán; mua vàng → Vàng; gửi / mở sổ tiết kiệm → Gửi tiết kiệm. Tiền lãi ngân hàng, lãi tiết kiệm nhận về → Thu đầu tư / Lãi ngân hàng; tiền lợi nhuận, chia lãi từ dự án → Thu từ dự án; cổ tức, tiền bán cổ phiếu → Cổ tức – chứng khoán.',
    '- Quán cà phê, trà sữa (Starbucks, Highlands, Phúc Long, Phê La, Gong Cha, Katinat, The Coffee House, Cộng, Trung Nguyên, Tocotoco, Mixue…) → mục cà phê / trà sữa nếu danh sách có. Nhà hàng, lẩu, nướng, đồ ăn nhanh (Pizza 4P\'s, Gogi, King BBQ, Meat Plus, Kichi Kichi, Manwah, KFC, Lotteria, Jollibee…) → Ăn uống.',
    '- KHÔNG đưa mã giao dịch, mã đơn hàng, số hoá đơn, mã QR vào noidung hay noi. noi là tên quán / cửa hàng viết gọn đúng thương hiệu (vd "Starbucks", "Highlands Coffee").',
    '- noidung viết tiếng Việt có dấu, ngắn gọn, vd "Đi chợ WinMart (12 món)", "Ăn tối Lẩu Phan", "Chuyển tiền học thêm cho cô Hoa".',
    '- Ảnh không đọc được hoặc không phải hoá đơn / giao dịch: "giaoDich": [] và ghi lý do vào "ghichu".'
  ].join('\n');
}

// giới hạn lượt đọc: 30 ảnh / phút, 200 ảnh / ngày mỗi người (tránh cạn lượt Gemini miễn phí)
function billLimit_() {
  var P = props_(), mk = Math.floor(Date.now() / 6e4), d = Utilities.formatDate(new Date(), 'Asia/Ho_Chi_Minh', 'yyyy-MM-dd'), q = {}; try { q = JSON.parse(P.getProperty('billN') || '{}'); } catch (e) {}
  if (q.d !== d) q = { d: d }; if (q.m !== mk) { q.m = mk; q.k = 0; }
  if (q.k >= 30) return 'Đã đọc 30 ảnh trong một phút. Đợi một phút rồi đọc tiếp.';
  if ((q[ME_] || 0) >= 200) return 'Hôm nay đã đọc 200 ảnh. Mai đọc tiếp hoặc nhập tay.';
  q[ME_] = (q[ME_] || 0) + 1; q.k++; P.setProperty('billN', JSON.stringify(q)); return '';
}

// đọc cài đặt từ một bản chụp (1 lần gọi Google thay vì hơn 10), như lệnh list
function bill_(b) {
  propsChup_(); var r; try { r = billDoc_(b); } finally { propsMoi_(); }
  if (r && r.loi) { loiMay_(r.loi, b); delete r.loi; } // Gemini hỏng (không tính hết lượt miễn phí)
  return r;
}
function billDoc_(b) {
  var key = props_().getProperty('gemKey');
  if (!key) return { ok: false, needKey: true, error: 'Chưa có khoá Gemini. Cần khoá thì app mới đọc được ảnh bill.' };
  if (!b.img) return { ok: false, error: 'Không có ảnh' };
  if (String(b.img).length > 13e6) return { ok: false, error: 'Tệp quá lớn (tối đa 9 MB)' };
  if (!/^(image\/(jpeg|png|webp|gif|heic|heif)|application\/pdf)$/.test(b.mime || 'image/jpeg')) return { ok: false, error: 'Chỉ đọc được ảnh hoặc PDF' };
  // cùng một ảnh vừa đọc trong 6 giờ → trả ngay kết quả cũ, không tốn lượt Gemini
  var cats = cats_(), CB = cache_(), hk = 'bl_' + hash_('bill', (b.nh ? 'nh' : '') + (b.mode || '') + '|' + JSON.stringify(cats) + '|' + b.img), hit = CB && CB.get(hk);
  if (hit) { try { hit = JSON.parse(hit); hit.cu = 1; hit.ms = 0; return hit; } catch (e) {} }
  var lim = billLimit_(); if (lim) return { ok: false, busy: true, error: lim };
  var today = Utilities.formatDate(new Date(), 'Asia/Ho_Chi_Minh', 'yyyy-MM-dd');
  var body = {
    contents: [{ role: 'user', parts: [
      { text: billPrompt_(cats, today) },
      { inline_data: { mime_type: b.mime || 'image/jpeg', data: b.img } }
    ] }],
    generationConfig: { temperature: 0, responseMimeType: 'application/json', maxOutputTokens: 4096 }
  };
  var t0 = Date.now(), P = props_(), C = cache_();
  var think = {}; try { think = JSON.parse(P.getProperty('gemThink') || '{}'); } catch (e) {}
  var models = trim3_(models_(key, b.mode)); if (b.alt && models.length > 1) models = models.slice(1).concat(models[0]); // lần gửi dự phòng: dùng model khác lần đầu
  var lastErr = '', busy = false, empty = null;
  for (var i = 0; i < models.length; i++) {
    var m = models[i], res, code, txt;
    if (i > 0 && Date.now() - t0 > 40000) { lastErr = 'Gemini phản hồi chậm, thử lại hoặc nhập tay'; busy = true; break; } // không để chờ quá lâu
    if (empty && /lite/.test(m)) continue; // Lite đã không đọc được → sang thẳng Flash
    if (C && C.get('q429_' + m)) { busy = true; lastErr = 'Hết lượt miễn phí của Gemini, thử lại sau ít phút'; continue; } // vừa hết lượt → bỏ qua ngay
    var lv = think[m] || 0;
    while (true) {
      var tc = thinkCfg_(m, lv);
      if (tc) body.generationConfig.thinkingConfig = tc; else delete body.generationConfig.thinkingConfig;
      try {
        res = UrlFetchApp.fetch(GEM_BASE + 'models/' + encodeURIComponent(m) + ':generateContent', {
          method: 'post', contentType: 'application/json', payload: JSON.stringify(body),
          headers: { 'x-goog-api-key': key }, muteHttpExceptions: true
        });
      } catch (e) { res = null; lastErr = 'Lỗi kết nối Gemini: ' + e.message; break; }
      code = res.getResponseCode(); txt = res.getContentText();
      if (code === 400 && /think|budget|level/i.test(txt) && thinkCfg_(m, lv + 1) !== undefined) { lv++; continue; } // model không nhận mức này → thử mức sau
      break;
    }
    if (!res) continue;
    if (lv !== (think[m] || 0)) { think[m] = lv; P.setProperty('gemThink', JSON.stringify(think)); }
    if (code === 200) {
      var out = parseGem_(txt, cats, today);
      if (out && !out.items.length && /lite/.test(m) && i < models.length - 1) { empty = out; continue; } // Lite không thấy gì → đọc lại bằng Flash
      if (out) { out.gm = Date.now() - t0; smartCat_(out.items, cats, b.nh); out.ok = true; out.model = m; out.ms = Date.now() - t0; if (out.items.length && CB) { try { CB.put(hk, JSON.stringify(out), 21600); } catch (e) {} } return out; }
      lastErr = 'Gemini trả về dữ liệu không đọc được';
      continue;
    }
    // khoá sai / hết hạn: Google hay trả mã 400 chứ không phải 401
    if (code === 401 || code === 403 || code === 400 && /API_KEY_INVALID|API key (not valid|expired)/i.test(txt)) return { ok: false, needKey: true, error: 'Khoá Gemini không còn hiệu lực. Dán khoá mới vào ô trên.', loi: 'Google không nhận khoá Gemini, mã ' + code };
    if (code === 429) { busy = true; lastErr = 'Hết lượt miễn phí của Gemini, thử lại sau ít phút'; if (C) C.put('q429_' + m, '1', 900); continue; }
    if (code === 503 || code === 500) { busy = true; lastErr = 'Gemini đang quá tải, thử lại sau'; continue; }
    lastErr = 'Gemini báo lỗi ' + code + ' (' + m + ')'; // 404 / 400: thử model khác
  }
  if (empty) { empty.ok = true; empty.ms = Date.now() - t0; return empty; }
  return { ok: false, busy: busy, error: lastErr || 'Không đọc được bill', loi: /^Hết lượt/.test(lastErr) ? '' : lastErr || 'Không đọc được bill' };
}

function parseGem_(txt, cats, today) {
  var j;
  try {
    var r = JSON.parse(txt), c = (r.candidates || [])[0];
    var s = ((c && c.content && c.content.parts) || []).filter(function (p) { return !p.thought; }).map(function (p) { return p.text || ''; }).join('');
    s = s.replace(/```json|```/g, '');
    var a = s.indexOf('{'), z = s.lastIndexOf('}');
    if (a < 0 || z < a) return null;
    j = JSON.parse(s.slice(a, z + 1));
  } catch (e) { return null; }
  var low = function (a) { return a.map(function (x) { return x.toLowerCase(); }); };
  var lc = low(cats.chi), lt = low(cats.thu);
  var gd = (j.giaoDich || j.giao_dich || []).map(function (g) {
    var t = /rut|nop/i.test(g.loai) ? 'ck' : /thu/i.test(g.loai) ? 'thu' : 'chi';
    var list = t === 'thu' ? cats.thu : cats.chi, ll = t === 'thu' ? lt : lc;
    var want = String(g.muc || '').toLowerCase().replace(/\s*\/\s*/g, ' / ').trim();
    var mi = ll.indexOf(want);
    if (mi < 0 && want) { // Gemini chỉ ghi phần mục con, vd "Nhà đất"
      var tail = want.split(' / ').pop();
      for (var q = 0; q < ll.length && mi < 0; q++) if (ll[q].split(' / ').pop() === tail) mi = q;
    }
    var d0 = isoOf_(g.ngay, 'Asia/Ho_Chi_Minh'), d = billDateFix_(d0, today); if (d && !isoOk_(d)) d = '';
    var dk = d && d !== d0 && d0 <= today ? d0 : ''; // ngày in trên bill trước khi đảo ngày / tháng → app hỏi người dùng chọn
    if (d > today) { // đoán năm sai → lùi một năm
      var y = +d.slice(0, 4) - 1; d = y + d.slice(4);
      if (d > today || !isoOk_(d)) d = '';
    }
    var mon = (g.mon || []).slice(0, 40).map(function (x) {
      if (Array.isArray(x)) x = { ten: x[0], sl: x[1], tien: x[2] };
      return { ten: String(x.ten || '').slice(0, 80), sl: +x.sl || 0, tien: numOf_(x.tien) };
    }).filter(function (x) { return x.ten; });
    var w = t === 'ck' ? (/nop/i.test(g.loai) ? 'tm' : 'nh') : /mat|cash/i.test(g.nguon) ? 'tm' : 'nh'; // không phải tiền mặt → ngân hàng; chuyển: w = ví bị trừ
    return {
      t: t, d: d, dk: dk, a: Math.abs(numOf_(g.tien)), w: w,
      c: t === 'ck' ? (w === 'tm' ? 'Nộp tiền vào ngân hàng' : 'Rút tiền mặt') : mi >= 0 ? list[mi] : list[list.length - 1],
      p: String(g.noi || '').slice(0, 120),
      n: String(g.noidung || '').slice(0, 300),
      wq: t !== 'ck' && !/mat|cash|ngan|bank/i.test(g.nguon) ? 1 : 0, // ảnh không cho biết trả bằng ví nào
      mon: mon
    };
  }).filter(function (g) { return g.a > 0; });
  return { kind: String(j.loaiAnh || ''), items: gd, note: String(j.ghichu || '').slice(0, 300) };
}

/* ---------- Chạy tay trong trình soạn Apps Script ---------- */
// Chạy MỘT lần để cấp quyền (bảng tính + kết nối Gemini + Google Calendar). Chạy lại khi bản mới cần thêm quyền.
function capQuyen() {
  // Google cho phép bỏ tích từng quyền khi cấp; dòng này buộc hỏi lại các quyền còn thiếu (vd Google Drive cho ảnh gia đình)
  if (ScriptApp.requireAllScopes) ScriptApp.requireAllScopes(ScriptApp.AuthMode.FULL);
  sheet_();
  try { UrlFetchApp.fetch(GEM_BASE + 'models', { muteHttpExceptions: true }); } catch (e) {}
  try { CalendarApp.getDefaultCalendar(); } catch (e) {} // quyền tạo nhắc ngày giỗ trên Google Calendar
  try { ScriptApp.getProjectTriggers(); } catch (e) {}     // quyền tự gia hạn nhắc hằng tháng
  var anh = '';                                             // quyền lưu ảnh gia đình trên Google Drive
  try { anh = 'OK – thư mục ảnh: https://drive.google.com/drive/folders/' + photoDir_().getId(); } catch (e) { anh = 'CHƯA ĐƯỢC – ' + e.message; }
  var au = auth_(); if (au.none || au.def && (!au.hash || au.exp)) datLaiMatKhau(); else Logger.log('Đã cấp quyền. Mật khẩu: ' + (au.def ? 'CÒN LÀ admin – mở app đổi ngay' : 'đã đặt'));
  Logger.log('Ảnh gia đình (Google Drive): ' + anh);
  Logger.log('Máy chủ bản ' + VER + '. Nhớ: Triển khai → Quản lý → Sửa → Phiên bản mới → Triển khai.');
}

// Quên mật khẩu: chạy hàm này → Nhật ký thực thi hiện MÃ MỘT LẦN (30 phút). Đăng nhập bằng mã, app bắt đặt mật khẩu mới. Mọi máy của chủ sổ bị đăng xuất.
function datLaiMatKhau() {
  var A = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789', h = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, ''), m = '';
  for (var i = 0; i < 12; i++) m += (i && i % 4 === 0 ? '-' : '') + A.charAt(parseInt(h.substr(i * 4, 4), 16) % A.length);
  var r = passRec_(m, true); r.exp = Date.now() + 30 * 6e4;
  props_().setProperty('auth', JSON.stringify(r));
  sessDrop_('c'); lfClear_(); // đăng xuất mọi máy của chủ sổ, bỏ khoá tạm do nhập sai nhiều lần
  Logger.log('MÃ ĐĂNG NHẬP MỘT LẦN của chủ sổ: ' + m + '  (dùng trong 30 phút, chỉ một lần; mật khẩu của người kia giữ nguyên)');
}

// Liệt kê các nhắc từ hôm nay trở đi trong lịch của app mà app không còn theo dõi (nghi thừa). CHỈ LIỆT KÊ, không xoá.
function lichThua_() { return lichThuaE_().map(function (e) { return Utilities.formatDate(e.getStartTime(), 'Asia/Ho_Chi_Minh', 'dd/MM/yyyy') + ' – ' + e.getTitle(); }); }
// Xoá các nhắc thừa DO APP TẠO (có dòng "từ app Thu chi gia đình" trong mô tả). Sự kiện người dùng tự thêm vào lịch này thì giữ. Mỗi lần tối đa 20.
function lichDon_() {
  if (!props_().getProperty('calId')) return { ok: true, n: 0, con: 0 };
  var L = lichThuaE_().filter(function (e) { return /từ app Thu chi gia đình/.test(e.getDescription() || ''); }), n = 0;
  L.slice(0, 20).forEach(function (e) { try { e.deleteEvent(); n++; } catch (er) {} });
  return { ok: true, n: n, con: L.length - n };
}
function lichThuaE_() {
  var co = {}, m = {}; ['evCal', 'evCd'].forEach(function (k) { try { m = JSON.parse(bigGet_(k) || '{}'); } catch (e) { m = {}; } Object.keys(m).forEach(function (e) { m[e].forEach(function (x) { co[x.i || x] = 1; }); }); });
  goneGet_().forEach(function (x) { co[x.i] = 1; });
  var a = new Date(); return evCal_().getEvents(a, new Date(a.getTime() + 6 * 366 * 864e5)).filter(function (e) { return !co[e.getId()]; });
}

// Soát sổ (Cài đặt → Check sổ → Soát sổ): CHỈ ĐỌC. Liệt kê những chỗ cần người xem, kèm tổng để đối chiếu trước / sau khi nâng cấp.
function soat_() {
  var sh = sheet_(), tz = tz_(), n = sh.getLastRow() - 1, R = n > 0 ? sh.getRange(2, 1, n, NCOL).getValues() : [], t = Utilities.formatDate(new Date(), 'Asia/Ho_Chi_Minh', 'yyyy-MM-dd');
  var rows = [], at = {}, S = {}, U = users_(), out = [], add = function (k, x) { (S[k] = S[k] || []).push(x); }, vn = function (d) { return d ? d.split('-').reverse().join('/') : 'không có ngày'; };
  var ten = function (o) { return 'dòng ' + o._r + ', ' + vn(o.d) + ', ' + (o.n || o.c) + ', ' + String(o.a).replace(/\B(?=(\d{3})+(?!\d))/g, '.') + ' đ, ' + U[o.u] + ' ghi'; };
  R.forEach(function (r, i) { if (r[1] === '' && r[4] === '') return; var o = rowOut_(r, tz); o._r = i + 2; rows.push(o); if (o.id) (at[o.id] = at[o.id] || []).push(o); });
  Object.keys(at).forEach(function (id) { if (at[id].length > 1) add('Trùng mã khoản', at[id].map(ten).join(' ↔ ')); });
  var no = {}; rows.forEach(function (o) { if (o.t === 'no' && o.c !== VC_) { var k = o.u + '|' + normVN_(o.p); (no[k] = no[k] || {})[o.c] = 1; } });
  var g = {}; rows.forEach(function (o) { if (o.t === 'no' && o.g) g[o.g] = 1; });
  rows.forEach(function (o) {
    if (isVC_(o) && !/~$/.test(o.id)) { var q = (at[pairId_(o.id)] || [])[0]; if (!q) add('Khoản vợ chồng thiếu một vế', ten(o)); else if (!mirror_(o, q)) add('Khoản vợ chồng hai vế lệch nhau', ten(o) + ' ↔ ' + ten(q)); }
    if (isVC_(o) && /~$/.test(o.id) && !at[pairId_(o.id)]) add('Khoản vợ chồng thiếu một vế', ten(o));
    if (/^(chi|thu)$/.test(o.t) && o.p && /lai vay|lai cho vay/.test(normVN_(o.c)) && !/^L:/.test(o.g || '') && !g[o.g] && Object.keys(no[o.u + '|' + normVN_(o.p)] || {}).length > 1) add('Lãi chưa rõ trả cá nhân hay ngân hàng cùng tên', ten(o));
    if (!o.d) add('Ngày không đọc được', ten(o)); else if (o.d > t) add('Ghi ngày sau hôm nay (chưa tính vào số dư)', ten(o));
    if (!o.a) add('Không có số tiền', ten(o)); if (!o.w) add('Chưa ghi ví', ten(o));
    if (o.t === 'no' && o.j && /^(cho|thu)$/.test(o.v)) add('Cho vay trong dự án (bản cũ tính nhầm thành lỗ / lãi)', o.j + ': ' + ten(o));
  });
  var NO = NOQT.split(rows), hd = [], num = function (x) { return String(Math.abs(x)).replace(/\B(?=(\d{3})+(?!\d))/g, '.'); };
  Object.keys(NO).forEach(function (k) {
    var o = NOQT.run(NO[k]), h = NOQT.run(NO[k], t), u = k.charAt(0), ai = U[u] + ' – ' + (/\|vc:$/.test(k) ? 'vợ chồng' : o.name || 'không tên'), m = {}; NO[k].forEach(function (r) { m[r.id] = r; });
    o.bad.forEach(function (x) { add({ over: 'Trả / thu vượt số đã vay', lost: 'Lần trả ghi cho khoản vay không còn', early: 'Trả trước ngày vay' }[x.code], ai + ': ' + ten(m[x.id])); });
    h.loans.forEach(function (x) { hd.push([ai, x.side === 'vay' ? 'vay' : 'cho vay', vn(x.r.d), x.a, x.left]); });
  });
  if (n > 0) sh.getRange(2, 1, n, NCOL).getFormulas().forEach(function (f, i) { if (TXT_COL.some(function (c) { return f[c]; })) add('Ô chữ đang là công thức', 'dòng ' + (i + 2)); });
  var tk = {}; rows.forEach(function (o) { var k = tk[o.u] = tk[o.u] || { so: 0, chi: 0, thu: 0, vay: 0, tra: 0, cho: 0, thuNo: 0, tm: 0, nh: 0 }; k.so++; if (o.d <= t) { if (o.t === 'ck') { var tu = o.w === 'tm' ? 'tm' : 'nh'; k[tu] -= o.a; k[tu === 'tm' ? 'nh' : 'tm'] += o.a; } else if (o.w) k[o.w] += o.t === 'thu' || /^(vay|thu|nl)$/.test(o.v || '') ? o.a : -o.a; } if (o.t === 'no') { var f = { vay: 'vay', tra: 'tra', cho: 'cho', thu: 'thuNo' }[o.v]; if (f) k[f] += o.a; } else if (k[o.t] !== undefined) k[o.t] += o.a; });
  Object.keys(S).forEach(function (k) { out.push({ k: k, n: S[k].length, l: S[k].slice(0, 100) }); });
  var lich = []; try { if (props_().getProperty('calId')) lich = lichThua_(); } catch (e) { lich = []; }
  if (lich.length) out.push({ k: 'Nhắc trong Google Calendar nghi thừa', n: lich.length, l: lich.slice(0, 100) });
  return { ok: true, so: rows.length, tong: tk, hd: hd, muc: out };
}
