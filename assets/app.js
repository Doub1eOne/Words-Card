/* 雅思词卡 · IELTS Vocabulary 7298
 * 纯前端 + 本地 Python 服务（Ollama 代理）
 */
'use strict';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');

/* 小喇叭图标 */
const SPK = '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path fill="currentColor" d="M4 9.5h3.2L12 5.5v13L7.2 14.5H4z"/><path d="M15.5 8.7a4.6 4.6 0 010 6.6M18 6.2a8 8 0 010 11.6" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>';

const LS = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { } },
};

const S = {
  meta: null,
  index: null,
  deck: 'c1',
  pos: 0,
  cards: [],
  mine: [],
  settings: { voice: '', rate: 0.95, auto: false, model: '', engine: 'auto', kokoro: 'bf_emma' },
  visited: new Set(),
  health: { ollama: false, models: [] },
  last: {},
  hist: [],
  view: 'card',
  prevDeck: 'c1',
  prevPos: 0,
};

/* ================= 工具 ================= */
let toastTimer = 0;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 1900);
}

const LISTS = new Map();
let LID = 0;
function reg(list) { const k = 't' + (++LID); LISTS.set(k, list); return k; }
function listOf(el) { const box = el.closest('[data-lt]'); return box ? (LISTS.get(box.dataset.lt) || []) : []; }

/* 把一段文本里的英文词变成可点词 */
function tokenize(text) {
  const src = String(text == null ? '' : text);
  const list = [];
  let out = '', last = 0, m;
  const re = /[A-Za-z][A-Za-z'’\-]*/g;
  while ((m = re.exec(src)) !== null) {
    out += esc(src.slice(last, m.index));
    const w = m[0];
    const i = list.length;
    list.push(w);
    const known = isKnown(w) ? ' known' : '';
    out += `<span class="tok${known}" data-ti="${i}">${esc(w)}</span>`;
    last = m.index + w.length;
  }
  out += esc(src.slice(last));
  return { html: out, list };
}

function linkify(text) {
  const t = tokenize(text);
  return `<span data-lt="${reg(t.list)}">${t.html}</span>`;
}

/* ================= 词库查询 ================= */
const LEMMA_RULES = [
  [/ies$/, 'y'], [/ied$/, 'y'], [/ying$/, 'y'],
  [/ves$/, 'f'], [/ves$/, 'fe'],
  [/xes$/, 'x'], [/ches$/, 'ch'], [/shes$/, 'sh'], [/sses$/, 'ss'],
  [/es$/, ''], [/s$/, ''],
  [/ied$/, 'ie'],
  [/ying$/, 'ie'],
  [/ing$/, ''], [/ing$/, 'e'],
  [/ed$/, ''], [/ed$/, 'e'],
  [/ier$/, 'y'], [/iest$/, 'y'],
  [/er$/, ''], [/er$/, 'e'], [/est$/, ''], [/est$/, 'e'],
  [/ily$/, 'y'], [/ly$/, ''],
  [/ment$/, ''], [/ness$/, ''], [/ally$/, 'al'],
];
function lemmaForms(word) {
  const w = word.toLowerCase();
  const out = new Set();
  for (const [re, rep] of LEMMA_RULES) {
    if (re.test(w)) {
      const base = w.replace(re, rep);
      if (base.length >= 2) {
        out.add(base);
        if (/([bdfglmnprtvz])\1$/.test(base + '') && base.length > 2) { }
        // 去掉双写辅音: running -> run
        if (/([bcdfghjklmnpqrstvwxz])\1$/.test(base)) out.add(base.slice(0, -1));
      }
    }
  }
  out.add(w.replace(/['’]s$/, ''));
  return [...out];
}
function lookupWord(key) {
  if (!S.index) return null;
  const k = String(key).toLowerCase().replace(/\s+/g, ' ').trim();
  if (S.index[k]) return { info: S.index[k], key: k, exact: true };
  for (const f of lemmaForms(k)) {
    if (S.index[f]) return { info: S.index[f], key: f, exact: false };
  }
  return null;
}
function isKnown(word) {
  if (!word || !S.index) return false;
  const k = word.toLowerCase();
  return !!S.index[k] || lemmaForms(k).some((f) => S.index[f]);
}
function findMine(word) {
  const k = String(word).toLowerCase().trim();
  const i = S.mine.findIndex((c) => String(c.w).toLowerCase().trim() === k);
  return i >= 0 ? { entry: S.mine[i], index: i } : null;
}
function chapterTitle(num) {
  const c = S.meta.chapters.find((x) => x.num === num);
  if (!c) return '';
  const parts = c.title.split(/[\s\u3000]+/);
  return parts[0] + (parts[1] ? ' · ' + parts.slice(1).join(' ') : '');
}

/* ================= 语音（英音） ================= */
const TTS = {
  voices: [],
  uk: null,
  audio: null,
  cache: new Map(),
  seq: 0,
  warned: false,
  init() {
    if (!('speechSynthesis' in window)) {
      $('#ttsHint').textContent = '当前浏览器不支持语音合成，将只使用本地 Kokoro 语音。';
    } else {
      this.refresh();
      window.speechSynthesis.onvoiceschanged = () => this.refresh();
      setTimeout(() => this.refresh(), 500);
    }
  },
  refresh() {
    if (!('speechSynthesis' in window)) return;
    const all = window.speechSynthesis.getVoices().filter((v) => /^en/i.test(v.lang));
    this.voices = all;
    const gb = all.filter((v) => /en[-_]gb/i.test(v.lang));
    const pref = ['Microsoft Hazel', 'Microsoft Libby', 'Microsoft Sonia', 'Microsoft Ryan',
      'Google UK English Female', 'Google UK English Male', 'Daniel', 'Kate', 'Serena', 'Arthur'];
    const chosen = S.settings.voice ? this.voices.find((v) => v.name === S.settings.voice) : null;
    let pick = chosen || null;
    if (!pick) for (const p of pref) { pick = gb.find((v) => v.name.indexOf(p) >= 0); if (pick) break; }
    this.uk = pick || gb[0] || all[0] || null;
    fillVoiceSelect();
  },
  useKokoro() {
    const eng = S.settings.engine || 'auto';
    if (eng === 'browser') return false;
    return !!S.health.tts;
  },
  stop() {
    this.seq++;
    if (this.audio) {
      try { this.audio.pause(); } catch (e) { }
      this.audio = null;
    }
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
    document.querySelectorAll('.speaking').forEach((n) => n.classList.remove('speaking'));
  },
  speak(text, el) {
    const t = String(text || '').replace(/[“”"]/g, '').trim();
    if (!t) return;
    this.stop();
    if (this.useKokoro()) this.speakKokoro(t, el);
    else this.speakBrowser(t, el);
  },
  async speakKokoro(text, el) {
    const voice = S.settings.kokoro || 'bf_emma';
    const rate = S.settings.rate || 0.95;
    const key = voice + '|' + rate + '|' + text;
    const id = this.seq;
    if (el) el.classList.add('speaking');
    let url = this.cache.get(key);
    try {
      if (!url) {
        const res = await fetch('/api/tts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text, voice, speed: rate }),
        });
        if (!res.ok) {
          const j = await res.json().catch(() => ({}));
          throw new Error(j.error || ('HTTP ' + res.status));
        }
        const blob = await res.blob();
        url = URL.createObjectURL(blob);
        if (this.cache.size > 400) {
          const first = this.cache.keys().next().value;
          const old = this.cache.get(first);
          this.cache.delete(first);
          if (old) URL.revokeObjectURL(old);
        }
        this.cache.set(key, url);
      }
      if (id !== this.seq) { if (el) el.classList.remove('speaking'); return; }
      const a = new Audio(url);
      this.audio = a;
      const done = () => { if (el) el.classList.remove('speaking'); };
      a.onended = done;
      a.onerror = done;
      try {
        await a.play();
      } catch (e) {
        // 浏览器自动播放限制：不算语音故障，退回系统语音即可
        done();
        this.speakBrowser(text, el);
      }
    } catch (err) {
      if (el) el.classList.remove('speaking');
      setTts(false, true);
      if (!this.warned) {
        this.warned = true;
        toast('本地 Kokoro 语音未就绪，已改用系统语音');
      }
      this.speakBrowser(text, el);
    }
  },
  speakBrowser(text, el) {
    if (!('speechSynthesis' in window)) return;
    const synth = window.speechSynthesis;
    synth.cancel();
    const u = new SpeechSynthesisUtterance(text);
    if (this.uk) { u.voice = this.uk; u.lang = this.uk.lang; } else { u.lang = 'en-GB'; }
    u.rate = S.settings.rate || 0.95;
    u.pitch = 1;
    const targets = el ? [el] : [];
    u.onstart = () => targets.forEach((t) => t.classList.add('speaking'));
    const clear = () => targets.forEach((t) => t.classList.remove('speaking'));
    u.onend = clear;
    u.onerror = clear;
    synth.speak(u);
    if (synth.paused) synth.resume();
  },
};

function fillKokoroSelect(list) {
  const sel = $('#selKokoro');
  if (!sel) return;
  const vs = list && list.length ? list : [
    { id: 'bf_emma', name: 'Emma（英音女声）' }, { id: 'bm_george', name: 'George（英音男声）' },
  ];
  sel.innerHTML = vs.map((v) => `<option value="${esc(v.id)}">${esc(v.name)}</option>`).join('');
  sel.value = S.settings.kokoro || 'bf_emma';
}

function fillVoiceSelect() {
  const sel = $('#selVoice');
  if (!sel) return;
  const gb = TTS.voices.filter((v) => /en[-_]gb/i.test(v.lang));
  const other = TTS.voices.filter((v) => !/en[-_]gb/i.test(v.lang));
  sel.innerHTML =
    (gb.length ? `<optgroup label="英音 en-GB">${gb.map((v) => `<option value="${esc(v.name)}">${esc(v.name)}</option>`).join('')}</optgroup>` : '') +
    (other.length ? `<optgroup label="其他英语（备用）">${other.map((v) => `<option value="${esc(v.name)}">${esc(v.name)} (${esc(v.lang)})</option>`).join('')}</optgroup>` : '');
  if (!sel.innerHTML) sel.innerHTML = '<option value="">未检测到系统英语语音</option>';
  if (TTS.uk) sel.value = S.settings.voice || TTS.uk.name;
  const hint = $('#ttsHint');
  if (S.health.tts) {
    hint.textContent = '英音由本地 Kokoro 语音合成（bf/bm 系列为英式发音），单词与例句都能离线朗读。';
  } else if (gb.length) {
    hint.textContent = `本地 Kokoro 未连接，改用系统语音「${(TTS.uk && TTS.uk.name) || gb[0].name}」。`;
  } else {
    hint.textContent = '本地 Kokoro 未连接，且系统未安装英式语音（en-GB）。可在 Windows 设置 → 时间和语言 → 语音 添加「英语(英国)」，或启动 Kokoro 容器。';
  }
}

/* ================= 侧边栏 ================= */
function renderSidebar() {
  const nav = $('#chapNav');
  nav.innerHTML = S.meta.chapters.map((c) => {
    const parts = c.title.split(/[\s\u3000]+/);
    return `<a data-deck="${c.id}" data-kind="deck">
      <span class="lv">${esc(c.level)}</span>
      <span class="nm">${esc(parts[0])} ${esc(parts.slice(1).join(' '))}</span>
      <span class="cnt">${c.count}</span>
      <i class="pg" data-pg="${c.id}" style="width:0"></i>
    </a>`;
  }).join('');

  const tn = $('#topicNav');
  tn.innerHTML = S.meta.topics.map((t) =>
    `<a data-topic="${esc(t.slug)}" data-kind="topic"><span class="nm">${esc(t.zh)}</span><span class="cnt">${t.count}</span></a>`
  ).join('');

  renderMineNav();
  paintProgress();
  syncSideActive();
}

function renderMineNav() {
  $('#mineNav').innerHTML =
    `<a data-deck="mine" data-kind="deck"><span class="nm">我的词卡</span><span class="cnt">${S.mine.length}</span></a>`;
}

function paintProgress() {
  const byCh = {};
  S.visited.forEach((k) => { const c = k.split(':')[0]; byCh[c] = (byCh[c] || 0) + 1; });
  S.meta.chapters.forEach((c) => {
    const el = document.querySelector(`[data-pg="${c.id}"]`);
    if (el) el.style.width = Math.min(100, (byCh[c.id] || 0) / c.count * 100).toFixed(1) + '%';
  });
  $('#sideDone').textContent = S.visited.size;
  $('#sideTotal').textContent = S.meta.total;
  $('#sideBar').style.width = Math.min(100, S.visited.size / S.meta.total * 100).toFixed(2) + '%';
}

function syncSideActive() {
  document.querySelectorAll('.nav a').forEach((a) => a.classList.remove('active'));
  if (S.view === 'card' && S.deck !== 'mine') {
    const a = document.querySelector(`.nav a[data-deck="${S.deck}"]`);
    if (a) a.classList.add('active');
  }
  if (S.view === 'card' && S.deck === 'mine') {
    const a = document.querySelector('.nav a[data-deck="mine"]');
    if (a) a.classList.add('active');
  }
}

/* ================= 数据加载 ================= */
async function loadDeck(id, pos) {
  S.deck = id;
  if (id === 'mine') {
    S.cards = await loadMineCards();
  } else {
    const res = await fetch(`data/cards/${id}.json`, { cache: 'no-cache' });
    S.cards = await res.json();
  }
  S.pos = Math.max(0, Math.min(pos || 0, S.cards.length - 1));
  renderCard();
}

async function loadMineCards() {
  const res = await fetch('/api/custom', { cache: 'no-store' });
  const json = await res.json();
  S.mine = (json.cards || []).map((c, i) => ({
    w: c.w,
    pos: c.pos || '',
    uk: c.uk || '',
    us: '',
    cefr: c.cefr || '',
    topic: c.topic || 'Ollama 查词',
    senses: (c.senses || []).map((s) => (typeof s === 'string' ? { pos: '', zh: s, en: '' } : { pos: s.pos || '', zh: s.zh || '', en: s.en || '' })),
    ex: (c.ex || []).map((e) => (typeof e === 'string' ? { en: e, zh: '' } : { en: e.en || '', zh: e.zh || '' })),
    col: (c.col || []).map((e) => (typeof e === 'string' ? { en: e, zh: '' } : { en: e.en || '', zh: e.zh || '' })),
    fam: c.fam || '',
    tip: c.tip || '',
    note: c.note || '',
    syn: c.syn || [], ant: c.ant || [],
    ch: 0, i, key: 'mine:' + i, kid: c.kid,
  }));
  renderMineNav();
  return S.mine;
}

/* ================= 词卡渲染 ================= */
function renderCard() {
  const e = S.cards[S.pos];
  const card = $('#card');
  if (!e) {
    card.innerHTML = `<div class="empty-tip">这里还没有词卡。<br/>${S.deck === 'mine' ? '点任意生词，用 Ollama 查询后即可创建词卡。' : ''}</div>`;
    $('#posLabel').textContent = '0 / 0';
    $('#scrub').max = 0; $('#scrub').value = 0;
    $('#prev').disabled = true; $('#next').disabled = true;
    return;
  }
  S.view = 'card';
  $('#viewCard').classList.remove('hidden');
  $('#viewTopic').classList.add('hidden');
  $('#viewMine').classList.add('hidden');

  const chips = [];
  if (e.cefr) chips.push(`<span class="chip lv">${esc(e.cefr)}</span>`);
  if (e.topic) chips.push(`<span class="chip">${esc(e.topic)}</span>`);
  if (S.deck === 'mine') chips.push(`<span class="chip">自定义</span>`);

  let html = `<div class="hw-row">
      <h1 class="hw" data-say="${esc(e.w)}" title="点击朗读">${esc(e.w)}</h1>
      <button class="say say-word" data-say="${esc(e.w)}" title="朗读单词">${SPK}</button>
      <span class="pos-n">${esc(e.pos || '')}</span>
      <span class="chips">${chips.join('')}</span>
    </div>`;

  if (e.uk || e.us) {
    html += `<div class="ipa-row">
      ${e.uk ? `<span class="ipa" data-say="${esc(e.w)}"><span class="tag">UK</span>${esc(e.uk)}</span>` : ''}
      ${e.us ? `<span class="ipa" data-say="${esc(e.w)}"><span class="tag">US</span>${esc(e.us)}</span>` : ''}
    </div>`;
  }

  if (e.senses && e.senses.length) {
    html += `<div class="sec"><div class="sec-h">释义</div><ol class="senses">` +
      e.senses.map((s, i) => `<li>
        <span class="no">${i + 1}</span>
        <div>
          <div class="zh">${s.pos ? `<span class="pos-t">${esc(s.pos)}</span>` : ''}${linkify(s.zh)}</div>
          ${s.en ? `<div class="en">${linkify(s.en)}</div>` : ''}
        </div></li>`).join('') + `</ol></div>`;
  }

  if (e.ex && e.ex.length) {
    html += `<div class="sec"><div class="sec-h">例句</div><ul class="ex">` +
      e.ex.map((x) => {
        const t = tokenize(x.en);
        return `<li class="ex-item" data-say="${esc(x.en)}">
          <button class="say" data-say="${esc(x.en)}" title="朗读整句">${SPK}</button>
          <p class="ex-en" data-lt="${reg(t.list)}" data-say="${esc(x.en)}">${t.html}</p>
          <p class="ex-zh">${esc(x.zh)}</p></li>`;
      }).join('') + `</ul></div>`;
  }

  if (e.col && e.col.length) {
    html += `<div class="sec"><div class="sec-h">常见搭配</div><div class="cols">` +
      e.col.map((c) => `<div class="col-item" data-say="${esc(c.en)}">
        <button class="say" data-say="${esc(c.en)}" title="朗读搭配">${SPK}</button>
        <span class="ce">${linkify(c.en)}</span><span class="cz">${esc(c.zh)}</span></div>`).join('') +
      `</div></div>`;
  }

  const extras = [];
  if (e.syn && e.syn.length) extras.push(`<span class="lab">近义</span>` + e.syn.map((w) => `<span class="ce">${linkify(w)}</span>`).join(''));
  if (e.ant && e.ant.length) extras.push(`<span class="lab">反义</span>` + e.ant.map((w) => `<span class="ce">${linkify(w)}</span>`).join(''));
  if (extras.length) {
    html += `<div class="sec"><div class="sec-h">近义 / 反义</div><div class="syn">${extras.join('')}</div></div>`;
  }

  if (e.fam) html += `<div class="sec"><div class="sec-h">派生词</div><div class="fam">${linkify(e.fam)}</div></div>`;
  if (e.tip) html += `<div class="sec"><div class="sec-h">使用提示</div><div class="tip">${linkify(e.tip)}</div></div>`;
  if (e.note) html += `<div class="note">备注：${linkify(e.note)}</div>`;

  card.innerHTML = html;

  $('#deckName').textContent = S.deck === 'mine' ? '我的词卡' : chapterTitle(e.ch);
  $('#posLabel').textContent = `第 ${S.pos + 1} / ${S.cards.length} 张`;
  const scrub = $('#scrub');
  scrub.max = Math.max(0, S.cards.length - 1);
  scrub.value = S.pos;
  $('#prev').disabled = S.pos <= 0;
  $('#next').disabled = S.pos >= S.cards.length - 1;

  markVisited();
  syncSideActive();
  window.scrollTo({ top: 0, behavior: 'smooth' });

  if (S.settings.auto) TTS.speak(e.w, card.querySelector('.hw'));
}

let saveTimer = 0;
function markVisited() {
  S.visited.add(S.deck + ':' + S.pos);
  S.last[S.deck] = S.pos;
  LS.set('wc.last', S.last);
  LS.set('wc.lastDeck', S.deck);
  paintProgress();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => LS.set('wc.visited', [...S.visited]), 1200);
}

function flashCard() {
  const c = $('#card');
  c.classList.remove('flash');
  void c.offsetWidth;
  c.classList.add('flash');
}

/* ---------- 跳转历史（返回跳转前） ---------- */
function pushHistEntry(h) {
  const top = S.hist[S.hist.length - 1];
  if (top && top.deck === h.deck && top.pos === h.pos) return;
  S.hist.push({ deck: h.deck, pos: h.pos });
  if (S.hist.length > 60) S.hist.shift();
  updateBackUI();
}

function pushHist() {
  pushHistEntry({ deck: S.deck, pos: S.pos });
}

function histLabel(h) {
  if (!h) return '当前';
  if (h.deck === 'mine') return '我的词卡 · 第 ' + (h.pos + 1) + ' 张';
  const c = S.meta.chapters.find((x) => x.id === h.deck);
  return (c ? c.title : h.deck) + ' · 第 ' + (h.pos + 1) + ' 张';
}

function updateBackUI() {
  const btn = $('#back');
  if (!btn) return;
  const n = S.hist.length;
  btn.disabled = n === 0;
  btn.title = n ? '返回：' + histLabel(S.hist[n - 1]) + '（Alt+←）' : '没有可以返回的跳转';
  btn.classList.toggle('has', n > 0);
}

async function goBack() {
  if (!S.hist.length) return;
  const target = S.hist.pop();
  updateBackUI();
  closePop();
  if (target.deck !== S.deck) {
    await loadDeck(target.deck, target.pos);
  } else {
    S.pos = Math.max(0, Math.min(target.pos, S.cards.length - 1));
    renderCard();
  }
  flashCard();
}

function stepTo(pos) {
  if (pos === S.pos) return;
  pushHist();
  S.pos = Math.max(0, Math.min(pos, S.cards.length - 1));
  renderCard();
}

async function goto(deck, pos, opts) {
  closePop();
  if (deck === S.deck && pos === S.pos) {
    renderCard();
    flashCard();
    return;
  }
  pushHist();
  if (deck === 'mine' && S.deck !== 'mine') { S.prevDeck = S.deck; S.prevPos = S.pos; }
  if (deck !== S.deck) {
    await loadDeck(deck, pos);
  } else {
    S.pos = Math.max(0, Math.min(pos, S.cards.length - 1));
    renderCard();
  }
  if (opts && opts.flash) flashCard();
}

/* ================= 弹层 ================= */
let POP = { open: false, key: '', el: null, word: '', ctx: '' };

function placePop(el) {
  const pop = $('#pop');
  pop.classList.remove('hidden');
  const r = el.getBoundingClientRect();
  const w = 330, h = pop.offsetHeight;
  let left = Math.min(window.innerWidth - w - 12, Math.max(12, r.left - 10));
  let top = r.bottom + 8;
  if (top + h > window.innerHeight - 12) top = Math.max(12, r.top - h - 8);
  pop.style.left = left + 'px';
  pop.style.top = top + 'px';
}

function closePop() {
  if (POP.abort) { try { POP.abort.abort(); } catch (e) { } }
  $('#pop').classList.add('hidden');
  POP = { open: false, key: '', el: null, word: '', ctx: '' };
}

function showVocabPop(el, hit, surface) {
  const info = hit.info;
  const pop = $('#pop');
  const mineHit = findMine(info.w);
  const sens = (info.z || '');
  pop.innerHTML = `<button class="pop-close" data-act="close">✕</button>
    <div class="pop-w"><b>${esc(info.w)}</b>${info.p ? `<span class="pp">${esc(info.p)}</span>` : ''}
      ${info.l ? `<span class="pl">${esc(info.l)}</span>` : ''}</div>
    ${info.u ? `<div class="pop-ipa">UK ${esc(info.u)}</div>` : ''}
    <div class="pop-zh"><span class="pz">${esc(sens)}</span></div>
    <div class="pop-meta">${esc(chapterTitle(info.c))} · 第 ${info.i + 1} 张${hit.exact ? '' : ` · 由「${esc(surface)}」变形`}</div>
    <div class="pop-acts">
      <button data-act="speak">🔊 英音</button>
      <button data-act="jump" class="primary">跳到词卡 →</button>
      ${mineHit ? '<button data-act="close">已在「我的词卡」</button>' : ''}
    </div>`;
  POP = { open: true, key: 'v:' + hit.key + ':' + surface, el, word: info.w, ctx: '' };
  POP.jump = { deck: 'c' + info.c, pos: info.i };
  placePop(el);
  pop.querySelector('[data-act="speak"]').onclick = () => TTS.speak(info.w);
  pop.querySelector('[data-act="jump"]').onclick = () => {
    goto('c' + info.c, info.i, { flash: true });
    toast('已跳到「' + info.w + '」· 左上角 ↩ 可返回');
  };
  pop.querySelectorAll('[data-act="close"]').forEach((b) => (b.onclick = closePop));
  pop.querySelector('.pop-close').onclick = closePop;
}

function showMinePop(el, m, surface) {
  const e = m.entry;
  const pop = $('#pop');
  pop.innerHTML = `<button class="pop-close" data-act="close">✕</button>
    <div class="pop-w"><b>${esc(e.w)}</b>${e.pos ? `<span class="pp">${esc(e.pos)}</span>` : ''}<span class="pl">我的词卡</span></div>
    ${e.uk ? `<div class="pop-ipa">UK ${esc(e.uk)}</div>` : ''}
    <div class="pop-zh">${(e.senses || []).map((s) => `<span class="pz">${esc(s.zh)}</span>`).join('') || '<span class="pz">（无释义）</span>'}</div>
    <div class="pop-acts">
      <button data-act="speak">🔊 英音</button>
      <button data-act="jump" class="primary">跳到词卡 →</button>
    </div>`;
  POP = { open: true, key: 'm:' + m.index + ':' + surface, el, word: e.w };
  pop.querySelector('[data-act="speak"]').onclick = () => TTS.speak(e.w);
  pop.querySelector('[data-act="jump"]').onclick = () => {
    goto('mine', m.index, { flash: true });
    toast('已跳到「' + e.w + '」· 左上角 ↩ 可返回');
  };
  pop.querySelector('.pop-close').onclick = closePop;
  placePop(el);
}

function showMissingPop(el, word, ctx) {
  const pop = $('#pop');
  pop.innerHTML = `<button class="pop-close" data-act="close">✕</button>
    <div class="pop-w"><b>${esc(word)}</b><span class="pl" style="background:var(--gold-soft);color:var(--gold)">词库未收录</span></div>
    <div class="pop-zh">7298 词词库里没有这个词。可用本地 Ollama 查释义与常见短语，满意就存成词卡。</div>
    <div class="pop-acts">
      <button data-act="speak">🔊 英音</button>
      <button data-act="ollama" class="primary">用 Ollama 查询</button>
    </div>
    <div class="pop-stream hidden"></div>`;
  POP = { open: true, key: 'x:' + word.toLowerCase(), el, word, ctx: ctx || '' };
  pop.querySelector('[data-act="speak"]').onclick = () => TTS.speak(word);
  pop.querySelector('[data-act="ollama"]').onclick = () => ollamaLookup(word, pop, ctx);
  pop.querySelector('.pop-close').onclick = closePop;
  placePop(el);
}

/* ================= Ollama ================= */
function parseAnalysis(t) {
  const section = (name) => {
    const m = t.match(new RegExp('【' + name + '】([\\s\\S]*?)(?=\\n?【|$)'));
    return m ? m[1].trim() : '';
  };
  const ipa = section('音标').split('\n')[0].trim();
  const posLine = section('词性').split('\n')[0].trim();
  const senseRaw = section('释义');
  const senses = [];
  senseRaw.split(/[；;\n]/).forEach((s) => {
    s = s.replace(/^\s*\d+[.、)]\s*/, '').trim();
    if (!s) return;
    const m = s.match(/^([a-zA-Z]+\.(?:\s*&\s*[a-zA-Z]+\.)?)\s*(.+)$/);
    if (m) senses.push({ pos: m[1].trim(), zh: m[2].trim(), en: '' });
    else senses.push({ pos: '', zh: s, en: '' });
  });
  const col = [];
  section('短语').split('\n').forEach((line) => {
    const s = line.replace(/^[-•*·]\s*/, '').trim();
    if (!s) return;
    const parts = s.split(/\s*(?:——|—|–|:|\|)\s*/);
    if (parts.length >= 2) col.push({ en: parts[0].trim(), zh: parts.slice(1).join(' — ').trim() });
    else col.push({ en: s, zh: '' });
  });
  const ex = [];
  section('例句').split('\n').forEach((line) => {
    const s = line.replace(/^[-•*·]\s*/, '').trim();
    if (!s) return;
    const parts = s.split(/\s*(?:——|—|–)\s*/);
    ex.push({ en: (parts[0] || '').trim(), zh: (parts[1] || '').trim() });
  });
  return { ipa, pos: posLine, senses, col, ex, tip: section('提示').trim(), raw: t };
}

function analysisHTML(p, streaming) {
  const out = [];
  if (p.ipa) out.push(`<h5>音标</h5><div class="s">${esc(p.ipa)}</div>`);
  if (p.senses.length) out.push(`<h5>释义</h5>` + p.senses.map((s) => `<div class="s">${s.pos ? `<span class="k">${esc(s.pos)}</span>` : ''}${esc(s.zh)}</div>`).join(''));
  if (p.col.length) out.push(`<h5>常见短语</h5>` + p.col.map((c) => `<div class="s"><b>${esc(c.en)}</b>${c.zh ? ` —— <span style="color:var(--ink-2)">${esc(c.zh)}</span>` : ''}</div>`).join(''));
  if (p.ex.length) out.push(`<h5>例句</h5>` + p.ex.map((e) => `<div class="s">${esc(e.en)}${e.zh ? `<br/><span style="color:var(--ink-2)">${esc(e.zh)}</span>` : ''}</div>`).join(''));
  if (p.tip) out.push(`<h5>提示</h5><div class="s">${esc(p.tip)}</div>`);
  if (!out.length) {
    return streaming
      ? `<div class="raw">${esc(p.raw || '')}</div>`
      : `<div class="raw">（没有解析出结构，原文如下）<br/>${esc(p.raw)}</div>`;
  }
  return out.join('');
}

async function ollamaLookup(word, pop, ctx) {
  const stream = pop.querySelector('.pop-stream');
  stream.classList.remove('hidden');
  stream.innerHTML = `<div class="pop-loading"><span class="spin"></span> 正在请求本地 Ollama（${esc(S.settings.model || '默认模型')}）…</div>`;
  const ctrl = new AbortController();
  if (POP.abort) { try { POP.abort.abort(); } catch (e) { } }
  POP.abort = ctrl;
  let text = '';
  try {
    const res = await fetch('/api/lookup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ word, model: S.settings.model, context: ctx || '' }),
      signal: ctrl.signal,
    });
    if (!res.ok) {
      const j = await res.json().catch(() => ({}));
      throw new Error(j.error || ('HTTP ' + res.status));
    }
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      text += dec.decode(value, { stream: true });
      const p = parseAnalysis(text);
      stream.innerHTML = analysisHTML(p, true);
      stream.scrollTop = stream.scrollHeight;
    }
  } catch (err) {
    if (err && err.name === 'AbortError') return;
    stream.innerHTML = `<div class="pop-loading" style="color:#c2543d">查询失败：${esc(err.message)}<br/>
      请确认本地 Ollama 已启动：docker start freelingo-ollama</div>`;
    const acts0 = pop.querySelector('.pop-acts');
    acts0.innerHTML = `<button data-act="speak">🔊 英音</button>
      <button data-act="retry" class="primary">重试</button>`;
    acts0.querySelector('[data-act="speak"]').onclick = () => TTS.speak(word);
    acts0.querySelector('[data-act="retry"]').onclick = () => ollamaLookup(word, pop, ctx);
    if (POP.el) placePop(POP.el);
    return;
  }

  const p = parseAnalysis(text);
  stream.innerHTML = analysisHTML(p, false);
  setHealth(true);
  const acts = pop.querySelector('.pop-acts');
  acts.innerHTML = `<button data-act="speak">🔊 英音</button>
    <button data-act="create" class="primary">＋ 创建词卡</button>
    <button data-act="again">重查</button>`;
  acts.querySelector('[data-act="speak"]').onclick = () => TTS.speak(word);
  acts.querySelector('[data-act="again"]').onclick = () => ollamaLookup(word, pop, ctx);
  acts.querySelector('[data-act="create"]').onclick = () => createCardFrom(word, p, acts);
  if (POP.el) placePop(POP.el);
}

async function createCardFrom(word, p, acts) {
  const card = {
    w: word,
    uk: p.ipa ? (p.ipa.startsWith('/') ? p.ipa : '/' + p.ipa.replace(/^\/|\/$/g, '') + '/') : '',
    pos: p.pos || (p.senses[0] && p.senses[0].pos) || '',
    senses: p.senses.length ? p.senses : [{ pos: '', zh: '（未获取到释义）', en: '' }],
    col: p.col,
    ex: p.ex,
    tip: p.tip,
    topic: 'Ollama 查词',
    cefr: '',
    source: 'ollama',
    created: Date.now(),
  };
  try {
    const res = await fetch('/api/custom', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ card }),
    });
    const j = await res.json();
    if (!j.ok) throw new Error(j.error || '保存失败');
    await loadMineCards();
    toast(j.dup ? '「' + word + '」已在词卡中' : '已创建词卡：' + word);
    acts.innerHTML = `<button data-act="speak">🔊 英音</button>
      <button data-act="jump" class="primary">查看词卡 →</button>`;
    acts.querySelector('[data-act="speak"]').onclick = () => TTS.speak(word);
    acts.querySelector('[data-act="jump"]').onclick = async () => {
      closePop();
      const idx = S.mine.findIndex((c) => String(c.w).toLowerCase() === word.toLowerCase());
      await goto('mine', Math.max(0, idx), { flash: true });
    };
  } catch (err) {
    toast('创建失败：' + err.message);
  }
}

/* ================= 词点击 ================= */
function candidates(list, i) {
  const out = [];
  const add = (a, b) => {
    if (a < 0 || b >= list.length || a > b) return;
    const key = list.slice(a, b + 1).join(' ').toLowerCase().replace(/\s+/g, ' ').trim();
    if (key && !out.includes(key)) out.push(key);
  };
  add(i - 1, i + 1); add(i - 1, i); add(i, i + 1); add(i, i);
  return out;
}

function onTok(el, ev) {
  const surface = el.textContent;
  const box = el.closest('[data-lt]');
  const list = box ? (LISTS.get(box.dataset.lt) || []) : [];
  const i = +el.dataset.ti;
  const cands = list.length ? candidates(list, i) : [[surface.toLowerCase()]];

  const ctxText = box && box.dataset.say ? box.dataset.say
    : (box && box.classList.contains('ex-en') ? box.textContent : '');

  let hit = null, hitKey = '';
  for (const c of cands) {
    const h = lookupWord(c);
    if (h) { hit = h; hitKey = c; break; }
  }

  if (hit) {
    const popKey = 'v:' + hit.key + ':' + surface;
    if (POP.open && POP.key === popKey) {  // 再次点击 → 跳转
      goto('c' + hit.info.c, hit.info.i, { flash: true });
      return;
    }
    TTS.speak(hit.info.w, el);
    showVocabPop(el, hit, surface);
    return;
  }

  const mineHit = findMine(surface);
  if (mineHit) {
    const popKey = 'm:' + mineHit.index + ':' + surface;
    if (POP.open && POP.key === popKey) { goto('mine', mineHit.index, { flash: true }); return; }
    TTS.speak(mineHit.entry.w, el);
    showMinePop(el, mineHit, surface);
    return;
  }

  // 未收录
  const clean = surface.replace(/^[^A-Za-z]+|[^A-Za-z]+$/g, '');
  if (!clean) return;
  const popKey = 'x:' + clean.toLowerCase();
  if (POP.open && POP.key === popKey) { closePop(); return; }
  TTS.speak(clean, el);
  showMissingPop(el, clean, ctxText);
}

/* ================= 主题索引 / 我的词卡视图 ================= */
function openTopic(slug) {
  const t = S.meta.topics.find((x) => x.slug === slug);
  if (!t) return;
  closePop();
  S.view = 'topic';
  $('#viewCard').classList.add('hidden');
  $('#viewMine').classList.add('hidden');
  $('#viewTopic').classList.remove('hidden');
  $('#topicTitle').textContent = '主题索引 · ' + t.zh;
  $('#topicSub').textContent = `${t.slug}（${t.zh}）· 共 ${t.words.length} 词 · 按字母序`;
  $('#topicList').innerHTML = t.words.map((w) => {
    const info = S.index[w.toLowerCase().replace(/\s+/g, ' ').trim()] || {};
    return `<div class="ix-row" data-jump="${info.c || 1}:${info.i == null ? 0 : info.i}">
      <span class="w">${esc(w)}</span>
      <span class="p">${esc(info.p || '')}</span>
      <span class="z">${esc(info.z || '')}</span>
      <span class="l">${esc(info.l || '')}</span>
    </div>`;
  }).join('');
  window.scrollTo({ top: 0 });
}

function openMine() {
  closePop();
  S.view = 'mine';
  $('#viewCard').classList.add('hidden');
  $('#viewTopic').classList.add('hidden');
  $('#viewMine').classList.remove('hidden');
  const list = $('#mineList');
  if (!S.mine.length) {
    list.innerHTML = `<div class="empty-tip">还没有自定义词卡。<br/>在任意词卡里点一个不认识的词 → 用 Ollama 查询 → 创建词卡。</div>`;
    return;
  }
  list.innerHTML = S.mine.map((c, i) => `<div class="mine-row" data-mine="${i}">
      <b>${esc(c.w)}</b>
      <span class="z">${esc((c.senses[0] || {}).zh || '')}</span>
      <button class="del" data-del="${esc(c.kid || '')}">删除</button>
    </div>`).join('');
}

/* ================= 事件 ================= */
function bind() {
  // 侧边栏
  $('.side').addEventListener('click', (e) => {
    const a = e.target.closest('a');
    if (!a) return;
    if (window.innerWidth <= 980) document.body.classList.remove('nav-open');
    if (a.dataset.deck) {
      const id = a.dataset.deck;
      if (id === 'mine') { openMine(); syncSideActive(); a.classList.add('active'); return; }
      goto(id, S.last[id] || 0);
      return;
    }
    if (a.dataset.topic) { openTopic(a.dataset.topic); }
  });

  $('#btnTopicToggle').onclick = (e) => {
    const nav = $('#topicNav');
    nav.classList.toggle('collapsed');
    e.target.textContent = nav.classList.contains('collapsed') ? '展开' : '收起';
  };

  // 词卡内点击
  document.addEventListener('click', (e) => {
    const sayBtn = e.target.closest('.say');
    if (sayBtn) {
      const exItem = sayBtn.closest('.ex-item');
      const colItem = sayBtn.closest('.col-item');
      const target = exItem ? exItem.querySelector('.ex-en') : (colItem || sayBtn);
      TTS.speak(sayBtn.dataset.say, target);
      return;
    }
    const tok = e.target.closest('.tok');
    if (tok) { e.stopPropagation(); onTok(tok, e); return; }
    const say = e.target.closest('[data-say]');
    if (say && !e.target.closest('#pop')) {
      TTS.speak(say.dataset.say, say);
      return;
    }
    if (!e.target.closest('#pop')) closePop();
  });

  $('#pop').addEventListener('click', (e) => {
    if (e.target.id === 'pop') return;
  });

  // 翻页
  $('#back').onclick = () => goBack();
  $('#prev').onclick = () => stepTo(S.pos - 1);
  $('#next').onclick = () => stepTo(S.pos + 1);
  let scrubStart = null;
  const sc = $('#scrub');
  sc.addEventListener('pointerdown', () => { scrubStart = S.pos; });
  sc.addEventListener('input', (e) => {
    S.pos = Math.max(0, Math.min(+e.target.value, S.cards.length - 1));
    renderCard();
  });
  sc.addEventListener('change', () => {
    if (scrubStart !== null && scrubStart !== S.pos) pushHistEntry({ deck: S.deck, pos: scrubStart });
    scrubStart = null;
  });

  // 列表视图点击
  $('#topicList').addEventListener('click', (e) => {
    const row = e.target.closest('[data-jump]');
    if (!row) return;
    const [c, i] = row.dataset.jump.split(':');
    goto('c' + c, +i, { flash: true });
  });
  $('#topicBack').onclick = () => goto(S.deck, S.pos);
  $('#mineBack').onclick = () => goto(S.prevDeck || 'c1', S.prevPos || 0);

  $('#mineList').addEventListener('click', async (e) => {
    const del = e.target.closest('[data-del]');
    if (del) {
      e.stopPropagation();
      const kid = del.dataset.del;
      if (!confirm('删除这张自定义词卡？')) return;
      await fetch('/api/custom/delete', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kid }),
      });
      await loadMineCards();
      openMine();
      toast('已删除');
      return;
    }
    const row = e.target.closest('[data-mine]');
    if (row) goto('mine', +row.dataset.mine, { flash: true });
  });

  // 搜索
  const search = $('#search'), results = $('#results');
  let searchIdx = 0, searchItems = [];
  const runSearch = () => {
    const q = search.value.trim().toLowerCase();
    if (!q) { results.classList.add('hidden'); searchItems = []; return; }
    const items = [];
    const starts = [], contains = [], zhHits = [];
    for (const k in S.index) {
      const it = S.index[k];
      if (k.startsWith(q)) starts.push(k);
      else if (k.includes(q)) contains.push(k);
      else if (it.z && it.z.indexOf(q) >= 0) zhHits.push(k);
      if (starts.length > 8 && q.length > 1) break;
    }
    const pick = [...starts, ...contains, ...zhHits].slice(0, 9);
    searchItems = pick;
    if (!pick.length) {
      results.innerHTML = `<div class="empty">没有匹配的词</div>`;
    } else {
      results.innerHTML = pick.map((k, i) => {
        const it = S.index[k];
        return `<div class="r${i === 0 ? ' on' : ''}" data-r="${i}">
          <b>${esc(it.w)}</b>
          <span class="m">${esc(it.z || '')}</span>
          <span class="lv">${esc(it.l || '')}</span>
        </div>`;
      }).join('');
    }
    searchIdx = 0;
    results.classList.remove('hidden');
  };
  search.addEventListener('input', runSearch);
  search.addEventListener('focus', () => { if (search.value.trim()) runSearch(); });
  search.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { search.blur(); results.classList.add('hidden'); return; }
    if (!searchItems.length) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      searchIdx = Math.max(0, Math.min(searchItems.length - 1, searchIdx + (e.key === 'ArrowDown' ? 1 : -1)));
      results.querySelectorAll('.r').forEach((r, i) => r.classList.toggle('on', i === searchIdx));
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      const k = searchItems[searchIdx];
      const it = S.index[k];
      if (it) { results.classList.add('hidden'); search.blur(); goto('c' + it.c, it.i, { flash: true }); }
    }
  });
  results.addEventListener('click', (e) => {
    const r = e.target.closest('[data-r]');
    if (!r) return;
    const k = searchItems[+r.dataset.r];
    const it = S.index[k];
    if (it) { results.classList.add('hidden'); goto('c' + it.c, it.i, { flash: true }); }
  });
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.search')) results.classList.add('hidden');
  });

  // 键盘
  document.addEventListener('keydown', (e) => {
    if (/input|textarea|select/i.test((e.target.tagName || ''))) return;
    if (e.altKey && e.key === 'ArrowLeft') { e.preventDefault(); goBack(); return; }
    if (e.key === 'Backspace') { e.preventDefault(); goBack(); return; }
    if (e.key === 'ArrowLeft') { $('#prev').click(); }
    else if (e.key === 'ArrowRight') { $('#next').click(); }
    else if (e.key === 'Escape') { closePop(); $('#viewTopic').classList.add('hidden'); if (S.view !== 'card') renderCard(); }
    else if (e.key === '/') { e.preventDefault(); search.focus(); }
  });

  // 主题 / 设置 / 外观
  $('#btnSettings').onclick = () => { $('#settings').classList.remove('hidden'); };
  $('#btnCloseSet').onclick = () => { $('#settings').classList.add('hidden'); };
  $('#settings').addEventListener('click', (e) => { if (e.target.id === 'settings') $('#settings').classList.add('hidden'); });

  $('#selVoice').onchange = (e) => {
    S.settings.voice = e.target.value;
    LS.set('wc.settings', S.settings);
    TTS.refresh();
    TTS.speak('library');
  };
  $('#selEngine').onchange = (e) => {
    S.settings.engine = e.target.value;
    LS.set('wc.settings', S.settings);
    TTS.speak('library');
    fillVoiceSelect();
  };
  $('#selKokoro').onchange = (e) => {
    S.settings.kokoro = e.target.value;
    LS.set('wc.settings', S.settings);
    TTS.speak('library');
  };
  $('#btnMenu').onclick = () => document.body.classList.toggle('nav-open');
  $('#rate').oninput = (e) => {
    S.settings.rate = +e.target.value;
    $('#rateVal').textContent = (+e.target.value).toFixed(2);
    LS.set('wc.settings', S.settings);
  };
  $('#autoRead').onchange = (e) => {
    S.settings.auto = e.target.checked;
    LS.set('wc.settings', S.settings);
  };
  $('#selModel').onchange = (e) => {
    S.settings.model = e.target.value;
    LS.set('wc.settings', S.settings);
  };

  $('#btnTheme').onclick = () => {
    const cur = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', cur);
    LS.set('wc.theme', cur);
  };

  window.addEventListener('resize', () => { if (POP.open && POP.el) placePop(POP.el); });
  window.addEventListener('scroll', () => {
    if (!POP.open) return;
    if (!document.body.contains(POP.el)) { closePop(); return; }
    placePop(POP.el);
  }, { passive: true });
}

/* ================= 健康检查 ================= */
function setHealth(on) {
  S.health.ollama = on;
  const el = $('#status');
  el.classList.toggle('on', on);
  el.classList.toggle('off', !on);
  el.querySelector('em').textContent = on ? 'Ollama 就绪' : 'Ollama 未启动';
  el.title = on ? '本地 Ollama 已连接' : '本地 Ollama 未连接：docker start freelingo-ollama';
}
function setTts(on, force) {
  S.health.ttsFails = on ? 0 : (S.health.ttsFails || 0) + 1;
  const neverChecked = !S.health.ttsInit;
  // 合成语音时 Kokoro 的 /health 可能被推理阻塞，允许偶发失败，连续两次才判定掉线
  if (!on && !force && !neverChecked && S.health.ttsFails < 2) return;
  S.health.ttsInit = true;
  S.health.tts = on;
  const el = $('#ttsStatus');
  el.classList.toggle('on', on);
  el.classList.toggle('off', !on);
  el.querySelector('em').textContent = on ? '英音就绪' : '系统语音';
  el.title = on ? '本地 Kokoro 英音语音已连接' : '本地 Kokoro 未连接：docker start freelingo-kokoro';
  fillVoiceSelect();
}
async function checkHealth() {
  try {
    const r = await fetch('/api/health', { cache: 'no-store' });
    const j = await r.json();
    setHealth(!!j.ollama);
    setTts(!!j.tts);
    if (j.voices) fillKokoroSelect(j.voices);
    S.health.models = j.models || [];
    const sel = $('#selModel');
    const models = S.health.models.map((m) => m.name).filter(Boolean);
    sel.innerHTML = models.length
      ? models.map((m) => `<option value="${esc(m)}">${esc(m)}</option>`).join('')
      : '<option value="">（未连接 Ollama）</option>';
    if (S.settings.model && models.includes(S.settings.model)) sel.value = S.settings.model;
    else if (models.length) { sel.value = models[0]; }
  } catch (e) {
    setHealth(false);
    setTts(false);
  }
}

/* ================= 启动 ================= */
async function boot() {
  const theme = LS.get('wc.theme', 'light');
  document.documentElement.setAttribute('data-theme', theme);

  S.settings = Object.assign(S.settings, LS.get('wc.settings', {}));
  S.last = LS.get('wc.last', {});
  (LS.get('wc.visited', []) || []).forEach((k) => S.visited.add(k));
  const lastDeck = LS.get('wc.lastDeck', 'c1');

  bind();
  TTS.init();

  const [meta, index] = await Promise.all([
    fetch('data/meta.json', { cache: 'no-cache' }).then((r) => r.json()),
    fetch('data/index.json', { cache: 'no-cache' }).then((r) => r.json()),
  ]);
  S.meta = meta;
  S.index = index;
  renderSidebar();

  $('#rate').value = S.settings.rate;
  $('#rateVal').textContent = (+S.settings.rate).toFixed(2);
  $('#autoRead').checked = !!S.settings.auto;
  $('#selEngine').value = S.settings.engine || 'auto';
  fillKokoroSelect();

  await loadMineCards().catch(() => { });
  checkHealth();
  setInterval(checkHealth, 25000);

  const deck = ['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'mine'].includes(lastDeck) ? lastDeck : 'c1';
  if (deck === 'mine') { await loadDeck('c1', S.last.c1 || 0); openMine(); }
  else await loadDeck(deck, S.last[deck] || 0);
}

boot();
