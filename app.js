/* 하끝 구술 퀴즈 v1.0.0 — 앱 로직 (PDF 추출·퀴즈·음성·채점·읽어주기·복습·설정) */
(function () {
  'use strict';

  var HK = window.HKCore;
  var pdfjsPromise = null;
  var PDFJS_URL = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.min.mjs';
  var PDFJS_WORKER = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs';
  var DB_NAME = 'hakkeut-voice';
  var DB_VER = 1;
  var LS_SETTINGS = 'hk.settings.v1';
  var LS_LASTDOC = 'hk.lastDoc.v1';
  var SPEEDS = [0.8, 1.0, 1.25, 1.5, 2.0];
  var SpeechRecognitionCtor = window.SpeechRecognition || window.webkitSpeechRecognition;

  var DEFAULT_SETTINGS = {
    baseUrl: 'https://apimaster.ai/v1',
    apiKey: '',
    model: 'gpt-6.2-sol',
    fastModel: 'gpt-6-luna',
    ttsEngine: 'web',
    webVoice: '',
    ttsModel: 'gpt-4o-mini-tts',
    ttsVoice: 'alloy',
    sttEngine: 'web',
    sttModel: 'whisper-1',
    autoRead: true,
    autoListen: true,
    autoSend: true,
    theme: 'auto',
    font: 'normal',
    readerSpeed: 1.0
  };

  var state = {
    docs: [],
    reviews: [],
    docId: null,
    chapterId: null,
    settings: Object.assign({}, DEFAULT_SETTINGS),
    quizType: 'essay',
    question: null,
    lastGrade: null,
    lastReviewBefore: null,
    generating: false,
    grading: false,
    lastQuestionText: '',
    reader: {
      sentences: [], paragraphs: [], idx: 0, playing: false, paused: false,
      speed: 1.0, repeat: false, token: 0, chapterId: null
    },
    rec: { mode: null, active: false, recog: null, mediaRecorder: null, stream: null, timer: null, whisper: false },
    tts: { token: 0, audio: null, utterance: null }
  };

  /* ---------------- 작은 도우미 ---------------- */
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function uid(prefix) {
    return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }
  function clamp(n, a, b) { return Math.max(a, Math.min(b, n)); }
  var toastTimer = null;
  function toast(msg, ms) {
    var el = $('#toast');
    if (!el) return;
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.hidden = true; }, ms || 2600);
  }
  function setStatus(el, html, cls) {
    if (!el) return;
    if (!html) { el.hidden = true; el.innerHTML = ''; el.className = 'status'; return; }
    el.hidden = false;
    el.innerHTML = html;
    el.className = 'status' + (cls ? ' ' + cls : '');
  }
  function fmtDue(ts) {
    var now = Date.now();
    var diff = ts - now;
    if (diff <= 0) return '지금 복습';
    var day = 24 * 60 * 60 * 1000;
    if (diff < 60 * 60 * 1000) return Math.max(1, Math.round(diff / 60000)) + '분 뒤';
    if (diff < day) return Math.round(diff / 3600000) + '시간 뒤';
    return Math.round(diff / day) + '일 뒤';
  }
  function dueText(item) {
    if (!item) return '10분 뒤';
    if (item.intervalDays > 0) {
      var d = new Date(item.due);
      return item.intervalDays + '일 뒤 (' + (d.getMonth() + 1) + '/' + d.getDate() + ')';
    }
    return '10분 뒤';
  }
  function overdueText(due, now) {
    var diff = now - due;
    if (diff < 60 * 60 * 1000) return '지금 복습';
    if (diff < 24 * 60 * 60 * 1000) return Math.floor(diff / 3600000) + '시간 지남';
    return Math.floor(diff / (24 * 60 * 60 * 1000)) + '일 지남';
  }
  function todayStr() {
    var d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  /* ---------------- 설정 ---------------- */
  function loadSettings() {
    var s = Object.assign({}, DEFAULT_SETTINGS);
    try {
      var raw = localStorage.getItem(LS_SETTINGS);
      if (raw) {
        var obj = JSON.parse(raw);
        for (var k in DEFAULT_SETTINGS) if (obj && obj[k] !== undefined) s[k] = obj[k];
      }
    } catch (e) { /* ignore */ }
    return s;
  }
  function saveSettings() {
    try { localStorage.setItem(LS_SETTINGS, JSON.stringify(state.settings)); } catch (e) { /* ignore */ }
    applyPrefs();
  }
  function applyPrefs() {
    var s = state.settings;
    document.documentElement.setAttribute('data-theme', s.theme || 'auto');
    document.documentElement.setAttribute('data-font', s.font || 'normal');
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', s.theme === 'dark' ? '#14121d' : '#f7f3ff');
  }

  /* ---------------- IndexedDB ---------------- */
  var dbp = null;
  function openDB() {
    if (dbp) return dbp;
    dbp = new Promise(function (resolve, reject) {
      var req = indexedDB.open(DB_NAME, DB_VER);
      req.onupgradeneeded = function () {
        var db = req.result;
        if (!db.objectStoreNames.contains('docs')) db.createObjectStore('docs', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('review')) db.createObjectStore('review', { keyPath: 'id' });
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error || new Error('IndexedDB 오류')); };
    });
    return dbp;
  }
  function idbAll(store) {
    return openDB().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(store, 'readonly');
        var req = tx.objectStore(store).getAll();
        req.onsuccess = function () { resolve(req.result || []); };
        req.onerror = function () { reject(req.error); };
      });
    });
  }
  function idbPut(store, val) {
    return openDB().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(store, 'readwrite');
        tx.objectStore(store).put(val);
        tx.oncomplete = function () { resolve(val); };
        tx.onerror = function () { reject(tx.error); };
      });
    });
  }
  function idbDel(store, key) {
    return openDB().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(store, 'readwrite');
        tx.objectStore(store).delete(key);
        tx.oncomplete = function () { resolve(); };
        tx.onerror = function () { reject(tx.error); };
      });
    });
  }
  function idbClear(store) {
    return openDB().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(store, 'readwrite');
        tx.objectStore(store).clear();
        tx.oncomplete = function () { resolve(); };
        tx.onerror = function () { reject(tx.error); };
      });
    });
  }

  /* ---------------- 현재 자료 ---------------- */
  function curDoc() {
    for (var i = 0; i < state.docs.length; i++) if (state.docs[i].id === state.docId) return state.docs[i];
    return null;
  }
  function docById(id) {
    for (var i = 0; i < state.docs.length; i++) if (state.docs[i].id === id) return state.docs[i];
    return null;
  }
  function curChapter() {
    var d = curDoc();
    if (!d) return null;
    for (var i = 0; i < d.chapters.length; i++) if (d.chapters[i].id === state.chapterId) return d.chapters[i];
    return d.chapters[0] || null;
  }
  function chapterById(doc, id) {
    if (!doc) return null;
    for (var i = 0; i < doc.chapters.length; i++) if (doc.chapters[i].id === id) return doc.chapters[i];
    return null;
  }
  function chapterIndex(doc, id) {
    if (!doc) return -1;
    for (var i = 0; i < doc.chapters.length; i++) if (doc.chapters[i].id === id) return i;
    return -1;
  }

  /* ================================================================
     탭 전환
  ================================================================ */
  function switchTab(tab) {
    if (!tab) tab = 'quiz';
    $$('.tab-panel').forEach(function (p) { p.classList.toggle('active', p.id === 'tab-' + tab); });
    $$('.nav-btn').forEach(function (b) { b.classList.toggle('active', b.getAttribute('data-tab') === tab); });
    document.body.setAttribute('data-tab', tab);
    var rc = $('#readerControls');
    if (rc) rc.hidden = tab !== 'read';
    if (tab === 'review') renderReview();
    if (tab === 'docs') renderDocs();
    if (tab === 'settings') renderSettings();
    if (tab === 'read') updateReaderUI();
    try { history.replaceState(null, '', tab === 'quiz' ? location.pathname : ('?tab=' + tab)); } catch (e) { /* ignore */ }
    if (tab !== 'read' && state.reader.playing) {
      // 다른 탭으로 가면 읽기는 계속하되 컨트롤은 하단에 유지되지 않으므로 멈춘다
      readerStop();
    }
  }

  /* ================================================================
     PDF 추출 (pdf.js, 브라우저 로컬)
  ================================================================ */
  function getPdfJs() {
    if (!pdfjsPromise) {
      pdfjsPromise = import(PDFJS_URL).then(function (mod) {
        mod.GlobalWorkerOptions.workerSrc = PDFJS_WORKER;
        return mod;
      }).catch(function (e) {
        pdfjsPromise = null;
        throw new Error('pdf.js 라이브러리를 불러오지 못했어요. 인터넷 연결을 확인해 주세요. (' + e.message + ')');
      });
    }
    return pdfjsPromise;
  }

  function joinTextItems(items) {
    var lines = [];
    var cur = '';
    var lastY = null, lastRight = null;
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      if (!it || !it.str) continue;
      var y = it.transform ? Math.round(it.transform[5]) : lastY;
      var x = it.transform ? it.transform[4] : null;
      if (lastY !== null && y !== null && lastY !== null && Math.abs(y - lastY) > 3) {
        if (cur.trim()) lines.push(cur.trim());
        cur = ''; lastRight = null;
      }
      if (cur && lastRight !== null && x !== null && x - lastRight > 2 && !/\s$/.test(cur) && !/^\s/.test(it.str)) {
        cur += ' ';
      }
      cur += it.str;
      if (it.width) lastRight = (x !== null ? x : (lastRight || 0)) + it.width;
      lastY = y;
      if (it.hasEOL) {
        if (cur.trim()) lines.push(cur.trim());
        cur = ''; lastY = null; lastRight = null;
      }
    }
    if (cur.trim()) lines.push(cur.trim());
    return lines.join('\n');
  }

  function extractPdf(file, onProgress) {
    return getPdfJs().then(function (pdfjs) {
      return file.arrayBuffer().then(function (buf) {
        return pdfjs.getDocument({ data: buf }).promise;
      }).then(function (pdf) {
        var pages = [];
        var chain = Promise.resolve();
        for (var i = 1; i <= pdf.numPages; i++) {
          (function (pageNum) {
            chain = chain.then(function () {
              return pdf.getPage(pageNum).then(function (page) {
                return page.getTextContent().then(function (tc) {
                  pages.push({ page: pageNum, text: HK.normalizeText(joinTextItems(tc.items)) });
                  if (onProgress) onProgress(pageNum, pdf.numPages);
                });
              });
            });
          })(i);
        }
        return chain.then(function () {
          return pdf.getOutline().catch(function () { return null; }).then(function (ol) {
            var outline = [];
            if (ol && ol.length) {
              var ochain = Promise.resolve();
              ol.forEach(function (item) {
                if (!item || !item.title) return;
                ochain = ochain.then(function () {
                  var dest = item.dest;
                  var p = (typeof dest === 'string') ? pdf.getDestination(dest) : Promise.resolve(dest);
                  return p.then(function (d) {
                    if (!Array.isArray(d) || !d.length) return;
                    var ref = d[0];
                    var idxP = (ref && typeof ref === 'object') ? pdf.getPageIndex(ref) : Promise.resolve(ref);
                    return idxP.then(function (idx) {
                      if (typeof idx === 'number' && isFinite(idx)) outline.push({ title: String(item.title), page: Math.round(idx) + 1 });
                    });
                  }).catch(function () {});
                });
              });
              return ochain.then(function () { return { pages: pages, outline: outline }; });
            }
            return { pages: pages, outline: outline };
          });
        });
      });
    });
  }

  function handlePdfUpload(files) {
    var arr = Array.prototype.slice.call(files || []);
    if (!arr.length) return;
    var statusEl = $('#uploadStatus');
    var seq = Promise.resolve();
    arr.forEach(function (file) {
      seq = seq.then(function () {
        setStatus(statusEl, '<span class="spinner"></span>' + esc(file.name) + ' 읽는 중…');
        return extractPdf(file, function (cur, total) {
          setStatus(statusEl, '<span class="spinner"></span>' + esc(file.name) + ' 읽는 중… ' + cur + '/' + total + '쪽');
        }).then(function (res) {
          var pages = res.pages || [];
          var hasText = pages.some(function (p) { return p.text && p.text.trim().length > 0; });
          if (!pages.length) throw new Error('쪽이 비어 있어요');
          if (!hasText) throw new Error('텍스트를 뽑지 못했어요. 스캔 이미지 PDF는 글자가 없어 OCR이 필요해요.');
          var chapters = HK.detectChapters(pages, res.outline && res.outline.length >= 2 ? res.outline : null);
          chapters.forEach(function (c, i) { c.id = uid('ch'); });
          var doc = {
            id: uid('doc'),
            name: file.name.replace(/\.pdf$/i, ''),
            createdAt: Date.now(),
            pageCount: pages.length,
            pages: pages,
            chapters: chapters,
            outline: res.outline || []
          };
          return idbPut('docs', doc).then(function () {
            state.docs.push(doc);
            return selectDoc(doc.id);
          }).then(function () {
            setStatus(statusEl, '✅ ' + esc(doc.name) + ' 저장 완료 — ' + doc.pageCount + '쪽 · 단원 ' + doc.chapters.length + '개', 'ok');
            toast(doc.name + ' 추가됨');
          });
        }).catch(function (e) {
          setStatus(statusEl, '❌ ' + esc(file.name) + ' — ' + esc(e.message || String(e)), 'error');
        });
      });
    });
  }

  /* ================================================================
     자료/단원 선택·편집
  ================================================================ */
  function renderDocSelectors() {
    var ds = $('#docSelect');
    var doc = curDoc();
    if (ds) {
      ds.innerHTML = '';
      state.docs.forEach(function (d) {
        var o = document.createElement('option');
        o.value = d.id;
        o.textContent = d.name.length > 26 ? d.name.slice(0, 25) + '…' : d.name;
        ds.appendChild(o);
      });
      if (doc) ds.value = doc.id;
    }
    var qs = $('#quizChapter'), rs = $('#readChapter');
    [qs, rs].forEach(function (sel) {
      if (!sel) return;
      sel.innerHTML = '';
      if (!doc) return;
      doc.chapters.forEach(function (c, i) {
        var o = document.createElement('option');
        o.value = c.id;
        o.textContent = (i + 1) + '. ' + c.title + ' (' + c.startPage + '–' + c.endPage + '쪽)';
        sel.appendChild(o);
      });
      if (state.chapterId) sel.value = state.chapterId;
      else if (doc.chapters[0]) sel.value = doc.chapters[0].id;
    });
    var ce = $('#chapterEditDoc');
    if (ce) ce.textContent = doc ? '— ' + doc.name : '';
  }

  function selectDoc(id) {
    var doc = docById(id) || state.docs[0] || null;
    state.docId = doc ? doc.id : null;
    if (doc) try { localStorage.setItem(LS_LASTDOC, doc.id); } catch (e) { /* ignore */ }
    state.question = null; state.lastGrade = null; state.lastReviewBefore = null; state.lastQuestionText = '';
    $('#quizCard').hidden = true;
    $('#answerCard').hidden = true;
    hideFeedback();
    setStatus($('#genStatus'), '');
    setStatus($('#quizStatus'), '');
    readerStopSilently();
    state.reader.chapterId = null;
    state.reader.sentences = []; state.reader.paragraphs = []; state.reader.idx = 0;
    state.chapterId = doc && doc.chapters[0] ? doc.chapters[0].id : null;
    renderDocSelectors();
    renderDocs();
    renderReview();
    loadReader(state.chapterId);
    return Promise.resolve();
  }

  function setChapterSelection(id, opts) {
    opts = opts || {};
    var doc = curDoc();
    if (!doc) return;
    if (!chapterById(doc, id)) id = doc.chapters[0] ? doc.chapters[0].id : null;
    state.chapterId = id;
    var qs = $('#quizChapter'), rs = $('#readChapter');
    if (qs) qs.value = id;
    if (rs) rs.value = id;
    if (!opts.keepReader && state.reader.chapterId !== id) {
      readerStopSilently();
      state.reader.chapterId = null;
      state.reader.sentences = [];
      state.reader.paragraphs = [];
      state.reader.idx = 0;
      loadReader(id);
    }
  }

  async function saveDoc(doc) {
    await idbPut('docs', doc);
  }

  function renderDocs() {
    var doc = curDoc();
    var dl = $('#docList');
    var cl = $('#chapterList');
    if (dl) {
      if (!state.docs.length) {
        dl.innerHTML = '<div class="empty">저장된 자료가 없어요. PDF를 올려 주세요.</div>';
      } else {
        dl.innerHTML = state.docs.map(function (d) {
          var cur = d.id === state.docId;
          return '<div class="doc-item' + (cur ? ' current' : '') + '" data-doc-id="' + esc(d.id) + '">' +
            '<div class="doc-top">' +
            '<div class="doc-name">' + (d.sample ? '🧪 ' : '📄 ') + esc(d.name) + '</div>' +
            (cur ? '<span class="badge">사용 중</span>' : '<button type="button" class="btn soft small" data-use-doc="' + esc(d.id) + '">이 자료 사용</button>') +
            '<button type="button" class="btn ghost small danger" data-del-doc="' + esc(d.id) + '" aria-label="삭제">🗑</button>' +
            '</div>' +
            '<div class="doc-sub">' + d.pageCount + '쪽 · 단원 ' + d.chapters.length + '개 · ' + new Date(d.createdAt).toLocaleDateString('ko-KR') + '</div>' +
            '</div>';
        }).join('');
      }
    }
    if (cl) {
      if (!doc) { cl.innerHTML = ''; return; }
      cl.innerHTML = doc.chapters.map(function (c, i) {
        return '<div class="chapter-item" data-ch-idx="' + i + '" data-ch-id="' + esc(c.id) + '">' +
          '<div class="ch-top">' +
          '<span class="ch-num">' + (i + 1) + '단원</span>' +
          '<input class="ch-title" type="text" value="' + esc(c.title) + '" data-ch-title="' + i + '" aria-label="' + (i + 1) + '단원 제목">' +
          '</div>' +
          '<div class="ch-sub">' +
          '<span>' + c.startPage + '–' + c.endPage + '쪽 (' + (c.endPage - c.startPage + 1) + '쪽)</span>' +
          '<span class="ch-actions">' +
          '<button type="button" class="btn ghost" data-read-ch="' + esc(c.id) + '">🎧 읽기</button>' +
          '<button type="button" class="btn ghost" data-split-ch="' + i + '">✂ 나누기</button>' +
          (i < doc.chapters.length - 1 ? '<button type="button" class="btn ghost" data-merge-ch="' + i + '">⬇ 다음과 합치기</button>' : '') +
          '</span></div></div>';
      }).join('');
    }
  }

  function refreshAfterChapterEdit() {
    renderDocSelectors();
    renderDocs();
    renderReview();
    if (state.chapterId && chapterById(curDoc(), state.chapterId)) {
      // 현재 단원이 유지되면 리더 다시 로드
      var wasPlaying = state.reader.playing;
      var idx = state.reader.idx;
      var same = state.reader.chapterId === state.chapterId;
      state.reader.chapterId = null;
      loadReader(state.chapterId, same ? idx : 0);
      if (wasPlaying) readerPlay(state.reader.idx);
    }
  }

  function renameChapter(idx, title) {
    var doc = curDoc(); if (!doc || !doc.chapters[idx]) return;
    var t = String(title || '').replace(/\s+/g, ' ').trim();
    if (!t) { toast('제목을 비울 수 없어요'); renderDocs(); return; }
    doc.chapters[idx].title = t.slice(0, 80);
    saveDoc(doc);
    refreshAfterChapterEdit();
  }

  function mergeChapter(idx) {
    var doc = curDoc(); if (!doc || !doc.chapters[idx] || !doc.chapters[idx + 1]) return;
    var a = doc.chapters[idx], b = doc.chapters[idx + 1];
    if (!confirm('“' + a.title + '” 과 “' + b.title + '” 을(를) 하나로 합칠까요?\n(' + a.startPage + '–' + b.endPage + '쪽)')) return;
    a.endPage = b.endPage;
    a.title = a.title + ' + ' + b.title;
    a.title = a.title.slice(0, 80);
    doc.chapters.splice(idx + 1, 1);
    saveDoc(doc).then(function () { refreshAfterChapterEdit(); toast('단원을 합쳤어요'); });
  }

  function splitChapter(idx) {
    var doc = curDoc(); if (!doc || !doc.chapters[idx]) return;
    var c = doc.chapters[idx];
    if (c.endPage <= c.startPage) { toast('1쪽짜리 단원은 나눌 수 없어요'); return; }
    var mid = Math.floor((c.startPage + c.endPage) / 2);
    var ans = window.prompt('몇 쪽부터 새 단원으로 나눌까요?\n(' + c.startPage + '–' + c.endPage + '쪽, 새 단원 시작 쪽)', String(mid + 1));
    if (ans === null) return;
    var p = parseInt(String(ans).replace(/[^0-9]/g, ''), 10);
    if (!isFinite(p) || p <= c.startPage || p > c.endPage) { toast(c.startPage + '초과 ~ ' + c.endPage + ' 이하 쪽으로 입력해 주세요'); return; }
    var second = { id: uid('ch'), title: c.title + ' (2)', startPage: p, endPage: c.endPage };
    c.endPage = p - 1;
    c.title = c.title + ' (1)';
    doc.chapters.splice(idx + 1, 0, second);
    saveDoc(doc).then(function () { refreshAfterChapterEdit(); toast('단원을 나눴어요'); });
  }

  function redetectChapters() {
    var doc = curDoc(); if (!doc) return;
    if (!confirm('자동 감지로 단원을 다시 나눌까요?\n직접 고친 제목과 범위는 사라집니다.')) return;
    var chs = HK.detectChapters(doc.pages, doc.outline && doc.outline.length >= 2 ? doc.outline : null);
    chs.forEach(function (c) { c.id = uid('ch'); });
    doc.chapters = chs;
    saveDoc(doc).then(function () {
      if (!chapterById(doc, state.chapterId)) state.chapterId = doc.chapters[0] ? doc.chapters[0].id : null;
      refreshAfterChapterEdit();
      toast('단원 ' + chs.length + '개로 다시 나눴어요');
    });
  }

  function deleteDoc(id) {
    var doc = docById(id); if (!doc) return;
    if (!confirm('“' + doc.name + '” 자료와 이 자료의 복습 기록을 지울까요?')) return;
    var wasCurrent = id === state.docId;
    idbDel('docs', id).then(function () {
      state.docs = state.docs.filter(function (d) { return d.id !== id; });
      var related = state.reviews.filter(function (r) { return r.docId === id; });
      return Promise.all(related.map(function (r) { return idbDel('review', r.id); })).then(function () {
        state.reviews = state.reviews.filter(function (r) { return r.docId !== id; });
        if (!state.docs.length) {
          var sample = HK.makeSampleDoc();
          return idbPut('docs', sample).then(function () { state.docs.push(sample); });
        }
      });
    }).then(function () {
      if (wasCurrent) return selectDoc(state.docs[0].id);
      renderDocs(); renderDocSelectors(); renderReview();
      toast('자료를 지웠어요');
    });
  }

  /* ================================================================
     AI 호출
  ================================================================ */
  function apiBase() {
    return String(state.settings.baseUrl || 'https://apimaster.ai/v1').trim().replace(/\/+$/, '');
  }
  function apiKey() { return String(state.settings.apiKey || '').trim(); }

  function callChat(messages, opts) {
    opts = opts || {};
    var key = apiKey();
    if (!key) return Promise.reject(new Error('설정에서 APIMaster API 키를 먼저 입력해 주세요.'));
    var base = apiBase();
    var body = {
      model: opts.model || state.settings.model || 'gpt-6.2-sol',
      messages: messages,
      temperature: opts.temperature == null ? 0.3 : opts.temperature
    };
    if (opts.maxTokens) body.max_tokens = opts.maxTokens;
    if (opts.json !== false) body.response_format = { type: 'json_object' };

    function doFetch(payload) {
      var ctrl = new AbortController();
      var timer = setTimeout(function () { ctrl.abort(); }, opts.timeout || 70000);
      return fetch(base + '/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + key },
        body: JSON.stringify(payload),
        signal: ctrl.signal
      }).then(function (res) {
        clearTimeout(timer);
        return res.text().then(function (txt) { return { res: res, txt: txt }; });
      }).catch(function (e) {
        clearTimeout(timer);
        if (e && e.name === 'AbortError') throw new Error('응답이 시간 초과됐어요. 잠시 뒤 다시 시도해 주세요.');
        throw new Error('네트워크 오류: ' + (e && e.message ? e.message : e));
      });
    }

    return doFetch(body).then(function (r) {
      var data = null;
      try { data = JSON.parse(r.txt); } catch (e) { /* ignore */ }
      // response_format 미지원 제공자면 한 번 빼고 재시도
      if (!r.res.ok && r.res.status === 400 && body.response_format && /response_format|json_object/i.test(r.txt)) {
        var b2 = Object.assign({}, body); delete b2.response_format;
        return doFetch(b2).then(function (r2) {
          var d2 = null; try { d2 = JSON.parse(r2.txt); } catch (e2) { /* ignore */ }
          if (!r2.res.ok) {
            var m2 = d2 && d2.error ? (d2.error.message || JSON.stringify(d2.error)) : r2.txt.slice(0, 200);
            throw new Error('API ' + r2.res.status + ': ' + m2);
          }
          return extractContent(d2);
        });
      }
      if (!r.res.ok) {
        var msg = data && data.error ? (data.error.message || JSON.stringify(data.error)) : r.txt.slice(0, 240);
        if (r.res.status === 401 || r.res.status === 403) msg += ' — 설정의 API 키와 모델 권한을 확인해 주세요.';
        if (r.res.status === 429) msg += ' — 잠시 뒤 다시 시도해 주세요.';
        throw new Error('API ' + r.res.status + ': ' + msg);
      }
      return extractContent(data);
    });
  }

  function extractContent(data) {
    var choice = data && data.choices && data.choices[0];
    var content = choice && choice.message ? choice.message.content : '';
    if (Array.isArray(content)) content = content.map(function (c) { return c && (c.text || c.content) || ''; }).join('');
    content = String(content || '').trim();
    if (!content) throw new Error('AI가 빈 응답을 보냈어요.');
    return content;
  }

  /* ---------------- 문제 출제 ---------------- */
  function pickSourceText(pages) {
    var total = 0;
    pages.forEach(function (p) { total += (p.text || '').length + 12; });
    function fmt(p) { return '[' + p.page + '쪽] ' + (p.text || ''); }
    if (total <= 8200) return pages.map(fmt).join('\n');
    var startIdx = pages.length > 2 ? Math.floor(Math.random() * (pages.length - 1)) : 0;
    var out = [], len = 0, i;
    for (i = startIdx; i < pages.length; i++) {
      var t = fmt(pages[i]);
      if (len + t.length > 8000 && out.length) break;
      out.push(t); len += t.length + 1;
    }
    for (i = startIdx - 1; i >= 0; i--) {
      var t2 = fmt(pages[i]);
      if (len + t2.length > 8000) break;
      out.unshift(t2); len += t2.length + 1;
    }
    return out.join('\n');
  }

  function modelForType(type) {
    if (type === 'ox' || type === 'short') return state.settings.fastModel || 'gpt-6-luna';
    return state.settings.model || 'gpt-6.2-sol';
  }

  function generateQuestion(opts) {
    opts = opts || {};
    if (!apiKey()) {
      toast('먼저 설정에서 API 키를 넣어줘');
      switchTab('settings');
      return;
    }
    if (state.generating) return;
    var doc = curDoc(), ch = curChapter();
    if (!doc || !ch) { toast('자료와 단원을 먼저 골라줘'); return; }
    state.generating = true;
    var genStatus = $('#genStatus');
    var btn = $('#btnGenerate');
    if (btn) btn.disabled = true;
    setStatus(genStatus, '<span class="spinner"></span>AI가 ' + esc(ch.title) + '에서 문제를 만드는 중…');
    hideFeedback();
    $('#answerCard').hidden = true;
    readerStopSilently();
    stopListeningSilently();

    var pages = HK.chapterPages(doc, ch);
    var sourceText = pickSourceText(pages);
    var reqType = state.quizType;
    var messages = HK.buildQuestionMessages(ch.title, sourceText, reqType, { avoid: state.lastQuestionText || '' });
    var model = reqType === 'ox' ? (state.settings.fastModel || 'gpt-6-luna') : (state.settings.model || 'gpt-6.2-sol');

    callChat(messages, { model: model, maxTokens: 900, temperature: 0.6 }).then(function (out) {
      var q = HK.parseQuestionJSON(out, reqType === 'ox' ? 'ox' : 'essay');
      if (!q) throw new Error('문제 형식을 해석하지 못했어요. 다시 시도해 주세요.');
      if (reqType === 'ox') q.type = 'ox';
      else if (reqType === 'essay' && (q.type === 'ox')) q.type = 'essay';
      state.question = {
        type: q.type || 'essay',
        question: q.question,
        answer_points: q.answer_points || [],
        source_pages: q.source_pages || [],
        chapterId: ch.id,
        chapterTitle: ch.title,
        docId: doc.id,
        reviewId: null
      };
      state.lastGrade = null;
      state.lastReviewBefore = null;
      state.lastQuestionText = q.question;
      $('#answerInput').value = '';
      hideInterim('answer');
      setStatus($('#quizStatus'), '');
      renderQuizCard();
      $('#answerCard').hidden = false;
      setStatus(genStatus, '');
      var readText = '문제. ' + q.question;
      if (q.type === 'ox' && q.answer_points && q.answer_points.length) {
        // O/X 정답은 읽지 않는다
      }
      speakQuiz(readText, true);
    }).catch(function (e) {
      setStatus(genStatus, '❌ ' + esc(e.message || String(e)) + ' — <button type="button" class="link-btn" id="btnGenRetry">다시 시도</button>', 'error');
      var rb = $('#btnGenRetry');
      if (rb) rb.addEventListener('click', function () { generateQuestion(); });
    }).then(function () {
      state.generating = false;
      if (btn) btn.disabled = false;
    });
  }

  function renderQuizCard() {
    var q = state.question;
    var card = $('#quizCard');
    if (!q) { card.hidden = true; return; }
    card.hidden = false;
    $('#quizModeBadge').textContent = q.type === 'ox' ? 'O/X·단답형' : (q.type === 'short' ? '단답형' : '서술·구술형');
    $('#quizChapterLabel').textContent = q.chapterTitle || '';
    $('#quizSourcePages').textContent = (q.source_pages && q.source_pages.length) ? ' · 원문 p.' + q.source_pages.join(', ') : '';
    $('#quizQuestion').textContent = q.question;
  }

  function speakQuizQuestion() {
    if (!state.question) return;
    speakQuiz('문제. ' + state.question.question, true);
  }

  /* ---------------- 채점 ---------------- */
  function buildContext(doc, ch, question, answer) {
    var pages = HK.chapterPages(doc, ch);
    var chunks = HK.chunkPages(pages, 800);
    var qText = question.question + ' ' + (question.answer_points || []).join(' ');
    var hits = HK.searchChunks(chunks, qText, 3);
    var ansHits = answer && answer.length > 4 ? HK.searchChunks(chunks, answer, 2) : [];
    var seen = {}, chosen = [];
    hits.concat(ansHits).forEach(function (h) {
      var k = h.chunk.page + ':' + h.chunk.idx;
      if (!seen[k]) { seen[k] = 1; chosen.push(h.chunk); }
    });
    var len = chosen.reduce(function (a, c) { return a + c.text.length; }, 0);
    if (len < 2600) {
      for (var i = 0; i < chunks.length && len < 3400; i++) {
        var c = chunks[i];
        var k2 = c.page + ':' + c.idx;
        if (!seen[k2]) { seen[k2] = 1; chosen.push(c); len += c.text.length; }
      }
    }
    chosen.sort(function (a, b) { return a.page - b.page || a.idx - b.idx; });
    var out = [], total = 0;
    for (var j = 0; j < chosen.length; j++) {
      var piece = '[' + chosen[j].page + '쪽] ' + chosen[j].text;
      if (total + piece.length > 7200) break;
      out.push(piece); total += piece.length + 2;
    }
    return out.join('\n\n');
  }

  function submitAnswer(textOverride) {
    var q = state.question;
    if (!q) { toast('먼저 문제를 내줘'); return; }
    var input = $('#answerInput');
    var answer = (textOverride != null ? textOverride : input.value).trim();
    if (!answer) { toast('답을 말하거나 입력해줘'); return; }
    if (state.grading) return;
    if (!apiKey()) { toast('먼저 설정에서 API 키를 넣어줘'); switchTab('settings'); return; }
    state.grading = true;
    var qStatus = $('#quizStatus');
    var btnSubmit = $('#btnSubmit'), btnMic = $('#btnMic');
    if (btnSubmit) btnSubmit.disabled = true;
    if (btnMic) btnMic.disabled = true;
    setStatus(qStatus, '<span class="spinner"></span>하끝 원문과 대조해 엄격 채점 중…');
    hideFeedback();
    stopQuizSpeech();

    var doc = docById(q.docId) || curDoc();
    var ch = chapterById(doc, q.chapterId) || curChapter();
    var context = doc && ch ? buildContext(doc, ch, q, answer) : '';
    var messages = HK.buildGradingMessages({
      chapterTitle: q.chapterTitle, type: q.type, question: q.question,
      answer_points: q.answer_points, context: context, answer: answer
    });
    var model = modelForType(q.type);

    callChat(messages, { model: model, maxTokens: 1400, temperature: 0.1 }).then(function (out) {
      var g = HK.parseGradingJSON(out);
      if (!g) throw new Error('채점 JSON을 해석하지 못했어요. 다시 시도해 주세요.');
      state.lastGrade = g;
      var existing = q.reviewId ? findReview(q.reviewId) : null;
      state.lastReviewBefore = existing ? { step: existing.step, ease: existing.ease, lapses: existing.lapses, reps: existing.reps } : null;
      return saveReviewResult(q, answer, g).then(function (item) {
        renderFeedback(answer, g, item);
        setStatus(qStatus, '');
        if (state.settings.autoRead) speakFeedback(g);
      });
    }).catch(function (e) {
      setStatus(qStatus, '❌ ' + esc(e.message || String(e)) + ' — <button type="button" class="link-btn" id="btnGradeRetry">다시 채점</button>', 'error');
      var rb = $('#btnGradeRetry');
      if (rb) rb.addEventListener('click', function () { submitAnswer(); });
    }).then(function () {
      state.grading = false;
      if (btnSubmit) btnSubmit.disabled = false;
      if (btnMic) btnMic.disabled = false;
    });
  }

  function findReview(id) {
    for (var i = 0; i < state.reviews.length; i++) if (state.reviews[i].id === id) return state.reviews[i];
    return null;
  }

  function saveReviewResult(q, answer, g) {
    var now = Date.now();
    var existing = q.reviewId ? findReview(q.reviewId) : null;
    var item = existing || {
      id: uid('r'), docId: q.docId, chapterId: q.chapterId, chapterTitle: q.chapterTitle,
      type: q.type, question: q.question, answer_points: q.answer_points || [],
      createdAt: now, history: []
    };
    var rating = HK.ratingFromScore(g.score);
    var sched = HK.nextReview(existing ? { step: item.step, ease: item.ease, lapses: item.lapses, reps: item.reps } : null, rating, now);
    item.lastScore = g.score;
    item.lastVerdict = g.verdict;
    item.lastAnswer = String(answer || '').slice(0, 2000);
    item.hit_keywords = g.hit_keywords;
    item.missed_keywords = g.missed_keywords;
    item.model_answer = g.model_answer;
    item.feedback = g.feedback;
    item.evidence = g.evidence;
    item.step = sched.step; item.ease = sched.ease; item.intervalDays = sched.intervalDays;
    item.due = sched.due; item.lapses = sched.lapses; item.reps = sched.reps;
    item.lastRating = sched.lastRating; item.lastReviewedAt = now;
    item.history.push({ at: now, score: g.score, verdict: g.verdict, answer: String(answer || '').slice(0, 600) });
    if (item.history.length > 40) item.history = item.history.slice(-40);
    if (!existing) state.reviews.push(item);
    q.reviewId = item.id;
    return idbPut('review', item).then(function () {
      updateDueBadge();
      renderReview();
      return item;
    });
  }

  function applySelfRating(rating) {
    var q = state.question; if (!q || !q.reviewId) return;
    var item = findReview(q.reviewId); if (!item) return;
    var sched = HK.nextReview(state.lastReviewBefore || null, rating, Date.now());
    item.step = sched.step; item.ease = sched.ease; item.intervalDays = sched.intervalDays;
    item.due = sched.due; item.lapses = sched.lapses; item.reps = sched.reps;
    item.lastRating = rating;
    idbPut('review', item).then(function () {
      updateDueBadge(); renderReview();
      $$('.self-rating .chip', $('#feedbackCard')).forEach(function (b) {
        b.classList.toggle('active', b.getAttribute('data-rate') === rating);
      });
      var ft = $('#fbDueText'); if (ft) ft.textContent = '다음 복습 ' + dueText(item);
      toast('다음 복습: ' + (rating === 'again' ? '10분 뒤' : sched.intervalDays + '일 뒤'));
    });
  }

  function gradeClass(score) {
    return score >= 85 ? 'good' : (score >= 60 ? 'mid' : 'again');
  }

  function renderFeedback(answer, g, item) {
    var card = $('#feedbackCard');
    var cls = gradeClass(g.score);
    var verdictText = g.verdict || (cls === 'good' ? '맞음' : cls === 'mid' ? '부분맞음' : '다시');
    var html = '';
    html += '<div class="score-head">' +
      '<div class="score-ring ' + cls + '" style="--p:' + g.score + '"><span>' + g.score + '</span></div>' +
      '<div><div class="verdict ' + cls + '">' + (verdictText === '맞음' ? '✅ 맞음' : verdictText === '부분맞음' ? '🟡 부분맞음' : '🔴 다시') + '</div>' +
      '<div class="muted small" id="fbDueText">다음 복습 ' + esc(dueText(item)) + '</div></div></div>';

    html += '<div class="fb-section"><h3>✅ 잘 맞춘 키워드</h3><div class="kw-list">';
    if (g.hit_keywords.length) g.hit_keywords.forEach(function (k) { html += '<span class="kw hit">' + esc(k) + '</span>'; });
    else html += '<span class="kw none">없음</span>';
    html += '</div></div>';

    html += '<div class="fb-section"><h3>❌ 빠진 필수 키워드</h3><div class="kw-list">';
    if (g.missed_keywords.length) g.missed_keywords.forEach(function (k) { html += '<span class="kw miss">' + esc(k) + '</span>'; });
    else html += '<span class="kw none">빠진 키워드 없음 👍</span>';
    html += '</div></div>';

    html += '<div class="fb-section"><h3>📖 하끝 원문 근거</h3>';
    if (g.evidence.length) {
      g.evidence.forEach(function (e) {
        html += '<blockquote class="evidence">' + (e.page ? '<span class="page-tag">p.' + e.page + '</span>' : '') + esc(e.quote) + '</blockquote>';
      });
    } else html += '<div class="muted small">제시된 근거가 없어요.</div>';
    html += '</div>';

    if (g.model_answer) {
      html += '<div class="fb-section"><h3>✨ 모범 답변 <button type="button" class="btn ghost small" data-read-model>🔊 읽어주기</button></h3>' +
        '<div class="model-answer">' + esc(g.model_answer) + '</div></div>';
    }
    if (g.feedback) {
      html += '<div class="fb-section feedback-text">💬 ' + esc(g.feedback) + '</div>';
    }
    html += '<div class="fb-section"><h3>🗣 내가 말한 답</h3><div class="my-answer">' + esc(answer || '(무응답)') + '</div></div>';

    var cur = item ? item.lastRating : '';
    html += '<div class="self-rating"><span>스스로 평가:</span>' +
      '<button type="button" class="chip' + (cur === 'again' ? ' active' : '') + '" data-rate="again">다시</button>' +
      '<button type="button" class="chip' + (cur === 'hard' ? ' active' : '') + '" data-rate="hard">애매</button>' +
      '<button type="button" class="chip' + (cur === 'good' ? ' active' : '') + '" data-rate="good">완벽</button>' +
      '</div>';

    html += '<div class="fb-actions">' +
      '<button type="button" class="btn primary grow big" id="btnRetry">🎙️ 다시 말해보기</button>' +
      '<button type="button" class="btn soft" id="btnNextAfter">다음 문제 →</button>' +
      '</div>';

    card.innerHTML = html;
    card.hidden = false;

    var readBtn = card.querySelector('[data-read-model]');
    if (readBtn) readBtn.addEventListener('click', function () {
      var t = (g.model_answer || '') + (g.feedback ? ' ' + g.feedback : '');
      speakQuiz(t, false);
    });
    $$('.self-rating .chip', card).forEach(function (b) {
      b.addEventListener('click', function () { applySelfRating(b.getAttribute('data-rate')); });
    });
    card.querySelector('#btnRetry').addEventListener('click', retryAnswer);
    card.querySelector('#btnNextAfter').addEventListener('click', function () { generateQuestion(); });
  }

  function hideFeedback() {
    var card = $('#feedbackCard');
    if (card) { card.hidden = true; card.innerHTML = ''; }
  }

  function speakFeedback(g) {
    var text = '';
    if (g.score >= 85) text += '잘했어요. ' + g.score + '점. ';
    else if (g.score >= 60) text += '부분 점수 ' + g.score + '점. ';
    else text += '다시. ' + g.score + '점. ';
    if (g.missed_keywords && g.missed_keywords.length) text += '빠진 키워드는 ' + g.missed_keywords.join(', ') + '. ';
    if (g.model_answer) text += '모범 답변. ' + g.model_answer;
    speakQuiz(text, false);
  }

  function retryAnswer() {
    if (!state.question) return;
    hideFeedback();
    $('#answerInput').value = '';
    hideInterim('answer');
    setStatus($('#quizStatus'), '');
    if (canListen()) {
      startListening('answer');
      toast('다시 말해보세요');
    } else {
      $('#answerInput').focus();
      toast('여기에 다시 입력해 주세요');
    }
  }

  /* ================================================================
     음성 인식 (Web Speech / Whisper)
  ================================================================ */
  function canListen() {
    if (state.settings.sttEngine === 'whisper') return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.MediaRecorder);
    return !!SpeechRecognitionCtor;
  }

  function updateMicUI() {
    var active = state.rec.active;
    var mode = state.rec.mode;
    var btn = $('#btnMic');
    if (btn) {
      btn.classList.toggle('recording', active && mode === 'answer');
      var label = $('#micLabel');
      if (label) label.textContent = (active && mode === 'answer') ? '듣는 중… (탭해서 멈춤)' : '말로 답하기';
    }
    var rbtn = $('#btnReaderMic');
    if (rbtn) rbtn.textContent = (active && mode === 'reader-cmd') ? '⏹ 듣는 중… (탭해서 멈춤)' : '🎙️ 말로 찾아 읽기';
  }

  function interimEl(mode) { return mode === 'answer' ? $('#interim') : $('#readerInterim'); }
  function showInterim(mode, text) {
    var el = interimEl(mode); if (!el) return;
    el.hidden = false;
    el.textContent = '🎙️ ' + (text || '듣는 중…');
  }
  function hideInterim(mode) {
    var el = interimEl(mode); if (!el) return;
    el.hidden = true; el.textContent = '';
  }

  function startListening(mode) {
    if (state.rec.active) {
      if (state.rec.mode === mode) { stopListening(); return; }
      stopListeningSilently();
    }
    if (mode === 'reader-cmd') {
      // 읽어주는 소리가 마이크에 들어가지 않게 잠시 멈춘다(취소하지 않음 → 명령 실패해도 이어듣기 가능)
      if (state.reader.playing && !state.reader.paused) readerPause();
      else if (!state.reader.playing) stopQuizSpeech();
    } else {
      if (state.reader.playing) readerStopSilently();
      stopQuizSpeech();
    }
    var s = state.settings;
    if (s.sttEngine === 'whisper' && navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.MediaRecorder) {
      startWhisper(mode);
      return;
    }
    if (!SpeechRecognitionCtor) {
      toast('이 브라우저는 음성 인식을 지원하지 않아요. 설정에서 Whisper로 바꾸거나 타이핑해 주세요.', 3600);
      return;
    }
    var recog;
    try { recog = new SpeechRecognitionCtor(); } catch (e) { toast('음성 인식을 시작하지 못했어요'); return; }
    recog.lang = 'ko-KR';
    recog.continuous = false;
    recog.interimResults = true;
    recog.maxAlternatives = 1;
    var finalText = '', lastInterim = '';
    state.rec = { mode: mode, active: true, recog: recog, mediaRecorder: null, stream: null, timer: null, whisper: false };
    updateMicUI();
    showInterim(mode, '듣는 중…');
    recog.onresult = function (ev) {
      var interim = '';
      for (var i = ev.resultIndex; i < ev.results.length; i++) {
        var r = ev.results[i];
        if (r.isFinal) finalText += r[0].transcript;
        else interim += r[0].transcript;
      }
      lastInterim = interim;
      showInterim(mode, finalText + interim);
    };
    recog.onerror = function (ev) {
      var code = ev && ev.error;
      if (code === 'no-speech') toast('소리가 안 들렸어요. 다시 말해줘');
      else if (code === 'not-allowed' || code === 'service-not-allowed') toast('마이크 권한을 허용해 주세요', 3600);
      else if (code !== 'aborted') toast('음성 인식 오류: ' + code);
    };
    recog.onend = function () {
      var text = (finalText || lastInterim || '').trim();
      var m = mode;
      state.rec = { mode: null, active: false, recog: null, mediaRecorder: null, stream: null, timer: null, whisper: false };
      updateMicUI();
      hideInterim(m);
      if (text) handleVoiceResult(m, text);
      else if (m === 'answer') toast('못 들었어요. 다시 말해줘');
    };
    try { recog.start(); } catch (e) {
      state.rec = { mode: null, active: false };
      updateMicUI(); hideInterim(mode);
      toast('음성 인식 시작 실패: ' + e.message);
    }
  }

  function stopListening() {
    if (!state.rec.active) return;
    if (state.rec.whisper) {
      clearTimeout(state.rec.timer);
      try { state.rec.mediaRecorder.stop(); } catch (e) { /* ignore */ }
      return;
    }
    try { state.rec.recog.stop(); } catch (e) { /* ignore */ }
  }
  function stopListeningSilently() {
    if (!state.rec.active) return;
    var mode = state.rec.mode;
    try {
      if (state.rec.whisper) {
        clearTimeout(state.rec.timer);
        state.rec.mediaRecorder.onstop = null;
        state.rec.mediaRecorder.stop();
        if (state.rec.stream) state.rec.stream.getTracks().forEach(function (t) { t.stop(); });
      } else if (state.rec.recog) {
        state.rec.recog.onend = null;
        state.rec.recog.onresult = null;
        state.rec.recog.abort();
      }
    } catch (e) { /* ignore */ }
    state.rec = { mode: null, active: false, recog: null, mediaRecorder: null, stream: null, timer: null, whisper: false };
    updateMicUI();
    hideInterim(mode);
  }

  function startWhisper(mode) {
    navigator.mediaDevices.getUserMedia({ audio: true }).then(function (stream) {
      var mr;
      try { mr = new MediaRecorder(stream); } catch (e) { stream.getTracks().forEach(function (t) { t.stop(); }); toast('녹음을 시작하지 못했어요'); return; }
      var chunks = [];
      mr.ondataavailable = function (e) { if (e.data && e.data.size) chunks.push(e.data); };
      mr.onstop = function () {
        clearTimeout(state.rec.timer);
        stream.getTracks().forEach(function (t) { t.stop(); });
        state.rec = { mode: null, active: false, recog: null, mediaRecorder: null, stream: null, timer: null, whisper: false };
        updateMicUI();
        var blob = new Blob(chunks, { type: mr.mimeType || 'audio/webm' });
        if (!blob.size) { hideInterim(mode); toast('녹음이 비었어요. 다시 말해줘'); return; }
        transcribeWhisper(blob, mode);
      };
      state.rec = { mode: mode, active: true, recog: null, mediaRecorder: mr, stream: stream, timer: null, whisper: true };
      mr.start();
      updateMicUI();
      showInterim(mode, '● 녹음 중… 다 말했으면 다시 눌러 멈춰 주세요');
      state.rec.timer = setTimeout(function () { if (state.rec.active && state.rec.whisper) { try { state.rec.mediaRecorder.stop(); } catch (e) { /* ignore */ } } }, 90000);
    }).catch(function (e) {
      toast('마이크 권한이 필요해요: ' + (e && e.message ? e.message : e), 3600);
    });
  }

  function transcribeWhisper(blob, mode) {
    var key = apiKey();
    if (!key) { toast('먼저 설정에서 API 키를 넣어줘'); return; }
    showInterim(mode, '받아쓰는 중…');
    var fd = new FormData();
    fd.append('file', blob, 'answer.webm');
    fd.append('model', state.settings.sttModel || 'whisper-1');
    fd.append('language', 'ko');
    fetch(apiBase() + '/audio/transcriptions', {
      method: 'POST', headers: { 'Authorization': 'Bearer ' + key }, body: fd
    }).then(function (res) {
      return res.text().then(function (txt) {
        var data = null; try { data = JSON.parse(txt); } catch (e) { /* ignore */ }
        hideInterim(mode);
        if (!res.ok) {
          var m = data && data.error ? (data.error.message || JSON.stringify(data.error)) : txt.slice(0, 160);
          throw new Error('Whisper ' + res.status + ': ' + m);
        }
        var text = data && data.text ? String(data.text).trim() : '';
        if (!text) { toast('못 들었어요. 다시 말해줘'); return; }
        handleVoiceResult(mode, text);
      });
    }).catch(function (e) {
      hideInterim(mode);
      toast('받아쓰기 실패: ' + (e.message || e), 3600);
    });
  }

  function handleVoiceResult(mode, text) {
    if (mode === 'answer') {
      var input = $('#answerInput');
      input.value = text;
      if (state.settings.autoSend) submitAnswer(text);
      else toast('받아쓰기 완료 — 채점하기를 눌러줘');
      return;
    }
    if (mode === 'reader-cmd') {
      var cmd = HK.parseVoiceCommand(text);
      executeReaderCommand(cmd, text);
      return;
    }
  }

  /* ================================================================
     TTS (Web Speech / OpenAI audio speech)
  ================================================================ */
  function pickWebVoice() {
    if (!('speechSynthesis' in window)) return null;
    var voices = [];
    try { voices = window.speechSynthesis.getVoices() || []; } catch (e) { voices = []; }
    if (!voices.length) return null;
    var want = state.settings.webVoice;
    if (want) {
      for (var i = 0; i < voices.length; i++) if (voices[i].voiceURI === want || voices[i].name === want) return voices[i];
    }
    var ko = voices.filter(function (v) { return /^ko([-_]|$)/i.test(v.lang || ''); });
    if (ko.length) {
      // 가능하면 한국어 로컬/고품질 우선
      return ko.filter(function (v) { return /google|premium|enhanced|sora|natural/i.test(v.name || ''); })[0] || ko[0];
    }
    return null;
  }

  function preloadVoices() {
    if (!('speechSynthesis' in window)) return;
    try {
      window.speechSynthesis.getVoices();
      window.speechSynthesis.onvoiceschanged = function () { fillWebVoiceSelect(); };
    } catch (e) { /* ignore */ }
  }

  function fillWebVoiceSelect() {
    var sel = $('#setWebVoice'); if (!sel) return;
    var cur = state.settings.webVoice || '';
    var voices = [];
    try { voices = window.speechSynthesis.getVoices() || []; } catch (e) { voices = []; }
    var ko = voices.filter(function (v) { return /^ko([-_]|$)/i.test(v.lang || ''); });
    var list = ko.length ? ko : voices;
    var html = '<option value="">자동 (한국어)</option>';
    list.forEach(function (v) {
      html += '<option value="' + esc(v.voiceURI) + '">' + esc(v.name + ' (' + v.lang + ')') + '</option>';
    });
    sel.innerHTML = html;
    sel.value = cur;
    if (sel.value !== cur) sel.value = '';
  }

  function cancelSpeech() {
    state.tts.token++;
    if (state.tts.audio) { try { state.tts.audio.pause(); } catch (e) { /* ignore */ } state.tts.audio = null; }
    state.tts.utterance = null;
    if ('speechSynthesis' in window) { try { window.speechSynthesis.cancel(); } catch (e) { /* ignore */ } }
  }

  function speakText(text, cb) {
    cb = cb || {};
    cancelSpeech();
    var tok = state.tts.token;
    var s = state.settings;
    var rate = cb.rate || 1;
    var isReader = !!cb.reader;

    if (!text) { if (cb.onend) cb.onend(); return; }

    if (s.ttsEngine === 'openai' && apiKey()) {
      fetch(apiBase() + '/audio/speech', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + apiKey() },
        body: JSON.stringify({
          model: s.ttsModel || 'gpt-4o-mini-tts',
          voice: s.ttsVoice || 'alloy',
          input: text,
          response_format: 'mp3',
          speed: clamp(rate, 0.25, 4.0)
        })
      }).then(function (res) {
        if (!res.ok) return res.text().then(function (t) { throw new Error('TTS ' + res.status + ': ' + t.slice(0, 140)); });
        return res.blob();
      }).then(function (blob) {
        if (tok !== state.tts.token) return;
        var url = URL.createObjectURL(blob);
        var audio = new Audio(url);
        audio.playbackRate = rate;
        state.tts.audio = audio;
        audio.onended = function () {
          URL.revokeObjectURL(url);
          if (tok !== state.tts.token) return;
          state.tts.audio = null;
          if (cb.onend) cb.onend();
        };
        audio.onerror = function () {
          URL.revokeObjectURL(url);
          if (tok !== state.tts.token) return;
          if (cb.onerror) cb.onerror('오디오 재생 실패');
        };
        audio.play().catch(function (e) {
          if (tok !== state.tts.token) return;
          if (cb.onerror) cb.onerror('재생이 막혔어요: ' + (e.message || e));
        });
      }).catch(function (e) {
        if (tok !== state.tts.token) return;
        if (cb.onerror) cb.onerror(e.message || String(e));
      });
      return;
    }

    if (!('speechSynthesis' in window)) {
      if (cb.onerror) cb.onerror('이 브라우저는 음성 합성을 지원하지 않아요');
      return;
    }
    var synth = window.speechSynthesis;
    var u = new SpeechSynthesisUtterance(String(text));
    u.lang = 'ko-KR';
    var voice = pickWebVoice();
    if (voice) u.voice = voice;
    u.rate = clamp(rate, 0.5, 2.5);
    u.pitch = 1;
    u.volume = 1;
    state.tts.utterance = u;
    u.onend = function () {
      state.tts.utterance = null;
      if (tok !== state.tts.token) return;
      if (cb.onend) cb.onend();
    };
    u.onerror = function (ev) {
      state.tts.utterance = null;
      if (tok !== state.tts.token) return;
      var code = ev && ev.error;
      if (code === 'interrupted' || code === 'canceled') return;
      if (cb.onerror) cb.onerror(code || 'speech error');
    };
    try { synth.speak(u); } catch (e) { if (cb.onerror) cb.onerror(e.message || String(e)); }
    if (isReader && synth.paused) { try { synth.resume(); } catch (e2) { /* ignore */ } }
  }

  function stopQuizSpeech() {
    cancelSpeech();
  }

  function speakQuiz(text, thenListen) {
    if (!text) return;
    // 읽어주기 중이면 조용히 멈춤
    state.reader.playing = false; state.reader.paused = false;
    cancelSpeech();
    if (typeof updateReaderUI === 'function') updateReaderUI();
    speakText(text, {
      rate: 1,
      onend: function () {
        if (thenListen && state.settings.autoListen && canListen() && !state.rec.active) {
          setTimeout(function () {
            if (!state.rec.active && state.question) startListening('answer');
          }, 450);
        }
      },
      onerror: function (err) { toast('읽어주기 오류: ' + err, 3200); }
    });
  }

  function testTts() {
    var st = $('#ttsStatus');
    setStatus(st, '<span class="spinner"></span>목소리 준비 중…');
    speakText('안녕하세요. 하끝 구술 퀴즈 읽어주기 목소리 테스트입니다.', {
      onend: function () { setStatus(st, '✅ 재생 완료', 'ok'); },
      onerror: function (err) { setStatus(st, '❌ ' + esc(err), 'error'); }
    });
    setTimeout(function () {
      if (!st.hidden && st.textContent.indexOf('준비') !== -1) setStatus(st, '재생 중… (소리가 안 나면 기기 무음/볼륨을 확인하세요)');
    }, 800);
  }

  /* ================================================================
     읽어주기(리더)
  ================================================================ */
  function loadReader(chapterId, startIdx) {
    var doc = curDoc();
    var ch = chapterById(doc, chapterId);
    if (!doc || !ch) {
      state.reader.sentences = []; state.reader.paragraphs = []; state.reader.idx = 0;
      renderReaderText();
      updateReaderUI();
      return;
    }
    var data = HK.buildReader(HK.chapterPages(doc, ch));
    state.reader.sentences = data.sentences;
    state.reader.paragraphs = data.paragraphs;
    state.reader.chapterId = ch.id;
    state.reader.idx = clamp(startIdx || 0, 0, Math.max(0, data.sentences.length - 1));
    state.reader.playing = false;
    state.reader.paused = false;
    renderReaderText();
    updateReaderUI();
  }

  function renderReaderText() {
    var el = $('#readerText'); if (!el) return;
    var r = state.reader;
    if (!r.sentences.length) {
      el.innerHTML = '<div class="empty-reader">이 단원에서 읽을 텍스트가 없어요. 다른 단원을 고르거나 PDF를 올려 주세요.</div>';
      return;
    }
    var html = '';
    var lastPage = null;
    r.paragraphs.forEach(function (p) {
      if (p.page !== lastPage) {
        html += '</p><div class="page-sep">' + p.page + '쪽</div><p class="para">';
        lastPage = p.page;
      } else {
        html += '</p><p class="para">';
      }
      for (var i = p.start; i <= p.end; i++) {
        html += '<span class="sent" data-i="' + i + '">' + esc(r.sentences[i].text) + ' </span>';
      }
    });
    html += '</p>';
    el.innerHTML = html;
    highlightCurrent(false);
  }

  function highlightCurrent(scroll) {
    var el = $('#readerText'); if (!el) return;
    $$('.sent.active', el).forEach(function (s) { s.classList.remove('active'); });
    var r = state.reader;
    var cur = el.querySelector('.sent[data-i="' + r.idx + '"]');
    if (cur) {
      cur.classList.add('active');
      if (scroll !== false) {
        try { cur.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (e) { cur.scrollIntoView(); }
      }
    }
  }

  function updateReaderUI() {
    var r = state.reader;
    var prog = $('#readerProgress'), pg = $('#readerPage'), pp = $('#btnPlayPause'), sp = $('#btnSpeed'), rp = $('#btnRepeat');
    if (prog) prog.textContent = (r.sentences.length ? (r.idx + 1) : 0) + ' / ' + r.sentences.length;
    if (pg) {
      var cur = r.sentences[r.idx];
      pg.textContent = cur ? (cur.page + '쪽') : '- 쪽';
    }
    if (pp) pp.textContent = (r.playing && !r.paused) ? '⏸' : '▶';
    if (sp) sp.textContent = (Number(r.speed) || 1).toFixed(2).replace(/0$/, '').replace(/\.$/, '.0') + '×';
    if (rp) rp.setAttribute('aria-pressed', r.repeat ? 'true' : 'false');
    var dis = !r.sentences.length;
    ['#btnPrevPara', '#btnNextPara', '#btnPlayPause', '#btnSpeed', '#btnRepeat'].forEach(function (sel) {
      var b = $(sel); if (b) b.disabled = dis;
    });
    updateMediaSession();
  }

  function readerPlay(fromIdx) {
    var r = state.reader;
    if (!r.sentences.length) {
      loadReader(state.chapterId);
      if (!r.sentences.length) { toast('읽을 텍스트가 없어요'); return; }
    }
    if (typeof fromIdx === 'number') r.idx = clamp(fromIdx, 0, r.sentences.length - 1);
    stopListeningSilently();
    state.reader.playing = true;
    state.reader.paused = false;
    r.token++;
    updateReaderUI();
    readerSpeakIndex(r.token);
  }

  function readerSpeakIndex(tok) {
    var r = state.reader;
    if (!r.playing || tok !== r.token) return;
    if (r.idx >= r.sentences.length) {
      r.playing = false; r.paused = false;
      updateReaderUI();
      toast('단원 끝까지 읽었어요');
      return;
    }
    var s = r.sentences[r.idx];
    highlightCurrent(true);
    updateReaderUI();
    speakText(s.text, {
      rate: r.speed,
      reader: true,
      onend: function () {
        if (tok !== r.token || !r.playing || r.paused) return;
        onReaderSentenceEnd();
      },
      onerror: function (err) {
        if (tok !== r.token) return;
        r.playing = false; r.paused = false;
        updateReaderUI();
        toast('읽어주기 오류: ' + err, 3200);
      }
    });
  }

  function onReaderSentenceEnd() {
    var r = state.reader;
    var cur = r.sentences[r.idx];
    if (!cur) return;
    if (r.repeat) {
      var para = null;
      for (var i = 0; i < r.paragraphs.length; i++) if (r.paragraphs[i].index === cur.para) { para = r.paragraphs[i]; break; }
      if (para && r.idx >= para.end) { r.idx = para.start; readerSpeakIndex(r.token); return; }
    }
    r.idx++;
    readerSpeakIndex(r.token);
  }

  function readerPauseResume() {
    var r = state.reader;
    if (!r.sentences.length) { readerPlay(); return; }
    if (!r.playing) { readerPlay(r.idx); return; }
    if (r.paused) {
      r.paused = false;
      if (state.tts.audio) { state.tts.audio.play().catch(function () { /* ignore */ }); }
      else if ('speechSynthesis' in window) { try { window.speechSynthesis.resume(); } catch (e) { /* ignore */ } }
    } else {
      r.paused = true;
      if (state.tts.audio) { try { state.tts.audio.pause(); } catch (e) { /* ignore */ } }
      else if ('speechSynthesis' in window) { try { window.speechSynthesis.pause(); } catch (e) { /* ignore */ } }
    }
    updateReaderUI();
  }

  function readerStopSilently() {
    var r = state.reader;
    r.playing = false; r.paused = false; r.token++;
    cancelSpeech();
    var pp = $('#btnPlayPause'); if (pp) pp.textContent = '▶';
    updateMediaSession();
  }

  function readerStop() {
    readerStopSilently();
    updateReaderUI();
  }

  function jumpPara(dir) {
    var r = state.reader;
    if (!r.sentences.length) return;
    var cur = r.sentences[r.idx];
    var pi = -1;
    for (var i = 0; i < r.paragraphs.length; i++) if (r.paragraphs[i].index === cur.para) { pi = i; break; }
    if (pi < 0) pi = 0;
    var np = r.paragraphs[clamp(pi + dir, 0, r.paragraphs.length - 1)];
    r.idx = np.start;
    if (r.playing) {
      r.paused = false;
      r.token++;
      highlightCurrent(true);
      updateReaderUI();
      readerSpeakIndex(r.token);
    } else {
      highlightCurrent(true);
      updateReaderUI();
    }
  }

  function cycleSpeed(dir) {
    var r = state.reader;
    var idx = 0, best = 99;
    SPEEDS.forEach(function (s, i) { var d = Math.abs(s - r.speed); if (d < best) { best = d; idx = i; } });
    idx = clamp(idx + dir, 0, SPEEDS.length - 1);
    r.speed = SPEEDS[idx];
    state.settings.readerSpeed = r.speed;
    try { localStorage.setItem(LS_SETTINGS, JSON.stringify(state.settings)); } catch (e) { /* ignore */ }
    if (r.playing && !r.paused) {
      r.token++;
      readerSpeakIndex(r.token);
    }
    updateReaderUI();
  }

  function toggleRepeat() {
    var r = state.reader;
    r.repeat = !r.repeat;
    updateReaderUI();
    toast(r.repeat ? '현재 문단 반복 ON' : '반복 OFF');
  }

  function executeReaderCommand(cmd, rawText) {
    var r = state.reader;
    var doc = curDoc();
    if (!doc) return;
    var msg = $('#readerCmdMsg');
    var say = function (t, cls) { setStatus(msg, esc(t), cls || 'ok'); };

    if (cmd.action === 'read-chapter') {
      var ch = doc.chapters[cmd.chapter - 1];
      if (!ch) { say('그 번호의 단원이 없어요. (지금 ' + doc.chapters.length + '단원)', 'error'); return; }
      setChapterSelection(ch.id);
      loadReader(ch.id, 0);
      readerPlay(0);
      say('“' + ch.title + '” ' + (cmd.chapter) + '단원 읽기를 시작해요');
      return;
    }
    if (cmd.action === 'read-page') {
      var ch2 = curChapter();
      if (!ch2 || cmd.page < ch2.startPage || cmd.page > ch2.endPage) {
        var found = null;
        for (var i = 0; i < doc.chapters.length; i++) if (cmd.page >= doc.chapters[i].startPage && cmd.page <= doc.chapters[i].endPage) { found = doc.chapters[i]; break; }
        if (found) { ch2 = found; setChapterSelection(found.id); loadReader(found.id); }
      }
      if (cmd.page < 1 || cmd.page > doc.pageCount) { say('이 자료는 1~' + doc.pageCount + '쪽까지 있어요', 'error'); return; }
      if (!r.sentences.length) loadReader(ch2 ? ch2.id : state.chapterId);
      var idx = -1;
      for (var j = 0; j < r.sentences.length; j++) if (r.sentences[j].page >= cmd.page) { idx = j; break; }
      if (idx < 0) { say(cmd.page + '쪽에 읽을 텍스트가 없어요', 'error'); return; }
      r.idx = idx;
      readerPlay(idx);
      say(cmd.page + '쪽부터 읽어요');
      return;
    }
    if (cmd.action === 'read-keyword') {
      if (!cmd.keyword) { say('어떤 부분을 읽을지 못 알아들었어요', 'error'); return; }
      var all = HK.buildReader(doc.pages);
      var gi = HK.findInSentences(all.sentences, cmd.keyword);
      if (gi < 0) { say('“' + cmd.keyword + '” 부분을 원문에서 찾지 못했어요', 'error'); return; }
      var s = all.sentences[gi];
      var targetCh = null;
      for (var k = 0; k < doc.chapters.length; k++) if (s.page >= doc.chapters[k].startPage && s.page <= doc.chapters[k].endPage) { targetCh = doc.chapters[k]; break; }
      if (targetCh) { setChapterSelection(targetCh.id); loadReader(targetCh.id); }
      var li = -1;
      for (var m = 0; m < r.sentences.length; m++) if (r.sentences[m].page === s.page && r.sentences[m].text === s.text) { li = m; break; }
      if (li < 0) li = HK.findInSentences(r.sentences, cmd.keyword);
      if (li < 0) li = 0;
      r.idx = li;
      readerPlay(li);
      say('“' + cmd.keyword + '” 부분을 찾았어요 (' + s.page + '쪽)');
      return;
    }
    if (cmd.action === 'pause') { readerStop(); say('읽기를 멈췄어요'); return; }
    if (cmd.action === 'next') { jumpPara(1); say('다음 문단으로 넘어갔어요'); return; }
    if (cmd.action === 'prev') { jumpPara(-1); say('이전 문단으로 돌아갔어요'); return; }
    if (cmd.action === 'faster') { cycleSpeed(1); say('읽기 속도 ' + r.speed + '배'); return; }
    if (cmd.action === 'slower') { cycleSpeed(-1); say('읽기 속도 ' + r.speed + '배'); return; }
    say('“' + (rawText || '') + '” 는 못 알아들었어요. 예: “3단원 읽어줘”, “25페이지 읽어줘”, “표본감사 부분 읽어줘”', 'error');
  }

  function readerSearch() {
    var inp = $('#readSearch');
    var q = inp && inp.value.trim();
    if (!q) { toast('찾을 키워드를 입력해 주세요'); return; }
    executeReaderCommand({ action: 'read-keyword', keyword: q }, q);
  }

  function setupMediaSession() {
    if (!('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.setActionHandler('play', function () {
        var r = state.reader;
        if (r.playing && r.paused) readerPauseResume(); else readerPlay();
      });
      navigator.mediaSession.setActionHandler('pause', function () { readerPauseResume(); });
      navigator.mediaSession.setActionHandler('previoustrack', function () { jumpPara(-1); });
      navigator.mediaSession.setActionHandler('nexttrack', function () { jumpPara(1); });
      navigator.mediaSession.setActionHandler('stop', function () { readerStop(); });
    } catch (e) { /* ignore */ }
  }

  function updateMediaSession() {
    if (!('mediaSession' in navigator)) return;
    try {
      var doc = curDoc(), ch = curChapter(), r = state.reader, cur = r.sentences[r.idx];
      if (window.MediaMetadata) {
        navigator.mediaSession.metadata = new window.MediaMetadata({
          title: ch ? ch.title : '하끝 읽어주기',
          artist: doc ? doc.name : '하끝 구술 퀴즈',
          album: cur ? (cur.page + '쪽 · ' + (state.reader.playing ? '읽는 중' : '읽어주기')) : '읽어주기'
        });
      }
      navigator.mediaSession.playbackState = (r.playing && !r.paused) ? 'playing' : 'paused';
    } catch (e) { /* ignore */ }
  }

  /* ================================================================
     복습·통계
  ================================================================ */
  function updateDueBadge() {
    var now = Date.now();
    var n = 0;
    state.reviews.forEach(function (r) { if (HK.dueToday(r, now)) n++; });
    var badge = $('#navBadge');
    if (badge) { badge.hidden = n === 0; badge.textContent = n > 99 ? '99+' : String(n); }
    var dc = $('#dueCount'); if (dc) dc.textContent = String(n);
    var sb = $('#btnStartReview'); if (sb) sb.disabled = n === 0;
  }

  function renderReview() {
    var now = Date.now();
    var due = state.reviews.filter(function (r) { return HK.dueToday(r, now); })
      .sort(function (a, b) { return a.due - b.due; });
    var list = $('#dueList');
    if (list) {
      if (!due.length) {
        list.innerHTML = '<div class="empty">오늘 복습할 문항이 없어요. 퀴즈를 풀면 망각곡선에 맞춰 여기에 모여요.</div>';
      } else {
        list.innerHTML = due.map(function (r) {
          var doc = docById(r.docId);
          var cls = gradeClass(r.lastScore || 0);
          var late = r.due < now ? ' · ' + overdueText(r.due, now) : '';
          return '<button type="button" class="due-item" data-due-id="' + esc(r.id) + '">' +
            '<span class="due-q">' + esc(r.question.length > 76 ? r.question.slice(0, 75) + '…' : r.question) +
            '<span class="due-meta">' + esc((doc ? doc.name + ' · ' : '') + (r.chapterTitle || '')) + ' · ' + (r.type === 'ox' ? 'O/X' : '서술') + late + '</span></span>' +
            '<span class="due-score ' + cls + '">' + (r.lastScore != null ? r.lastScore : '-') + '</span></button>';
        }).join('');
      }
    }
    updateDueBadge();

    var stats = $('#statsList');
    var doc = curDoc();
    if (!stats) return;
    if (!doc) { stats.innerHTML = '<div class="empty">자료가 없어요.</div>'; return; }
    var html = '';
    doc.chapters.forEach(function (c, i) {
      var items = state.reviews.filter(function (r) { return r.docId === doc.id && r.chapterId === c.id; });
      var total = items.length;
      var mastered = items.filter(function (r) { return (r.lastScore || 0) >= 85; }).length;
      var avg = total ? Math.round(items.reduce(function (a, r) { return a + (r.lastScore || 0); }, 0) / total) : 0;
      var pct = total ? Math.round(mastered / total * 100) : 0;
      var weak = {};
      items.forEach(function (r) { (r.missed_keywords || []).forEach(function (k) { weak[k] = (weak[k] || 0) + 1; }); });
      var weakTop = Object.keys(weak).sort(function (a, b) { return weak[b] - weak[a]; }).slice(0, 5);
      html += '<div class="stat-row">' +
        '<div class="stat-top"><span>' + (i + 1) + '. ' + esc(c.title) + '</span><span>' + pct + '%</span></div>' +
        '<div class="stat-bar"><i style="width:' + pct + '%"></i></div>' +
        '<div class="stat-sub"><span>문항 ' + total + '개</span><span>완벽 ' + mastered + '</span><span>평균 ' + (total ? avg + '점' : '-') + '</span></div>' +
        (weakTop.length ? '<div class="weak-kws">' + weakTop.map(function (k) { return '<span class="kw">' + esc(k) + ' ×' + weak[k] + '</span>'; }).join('') + '</div>' : '') +
        '</div>';
    });
    stats.innerHTML = html || '<div class="empty">단원이 없어요.</div>';
  }

  function startReviewItem(id) {
    var item = findReview(id); if (!item) return;
    if (item.docId !== state.docId) {
      selectDoc(item.docId).then(function () { startReviewItem(id); });
      return;
    }
    var doc = curDoc();
    if (!chapterById(doc, item.chapterId)) {
      // 단원이 지워졌으면 현재 단원 기준
      item.chapterTitle = curChapter() ? curChapter().title : item.chapterTitle;
      item.chapterId = state.chapterId;
    }
    setChapterSelection(item.chapterId, { keepReader: true });
    state.question = {
      type: item.type || 'essay', question: item.question,
      answer_points: item.answer_points || [], source_pages: [],
      chapterId: item.chapterId, chapterTitle: item.chapterTitle || '',
      docId: item.docId, reviewId: item.id
    };
    state.lastGrade = null; state.lastReviewBefore = null;
    $('#answerInput').value = '';
    hideInterim('answer'); hideFeedback(); setStatus($('#quizStatus'), ''); setStatus($('#genStatus'), '');
    renderQuizCard();
    $('#answerCard').hidden = false;
    switchTab('quiz');
    if (state.settings.autoRead) speakQuiz('복습 문제. ' + item.question, true);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function startReview() {
    var now = Date.now();
    var due = state.reviews.filter(function (r) { return HK.dueToday(r, now); }).sort(function (a, b) { return a.due - b.due; });
    if (!due.length) { toast('오늘 복습할 문항이 없어요'); return; }
    startReviewItem(due[0].id);
  }

  /* ================================================================
     설정 화면
  ================================================================ */
  function renderSettings() {
    var s = state.settings;
    $('#setBaseUrl').value = s.baseUrl || '';
    $('#setApiKey').value = s.apiKey || '';
    $('#setModel').value = s.model || '';
    $('#setFastModel').value = s.fastModel || '';
    $('#setTtsEngine').value = s.ttsEngine || 'web';
    $('#setTtsModel').value = s.ttsModel || '';
    $('#setTtsVoice').value = s.ttsVoice || 'alloy';
    $('#setSttEngine').value = s.sttEngine || 'web';
    $('#setSttModel').value = s.sttModel || '';
    $('#setAutoRead').checked = !!s.autoRead;
    $('#setAutoListen').checked = !!s.autoListen;
    $('#setAutoSend').checked = !!s.autoSend;
    $('#setTheme').value = s.theme || 'auto';
    $('#setFont').value = s.font || 'normal';
    fillWebVoiceSelect();
    toggleEngineFields();
  }

  function toggleEngineFields() {
    var tts = $('#setTtsEngine').value;
    $('#webVoiceField').style.display = tts === 'web' ? '' : 'none';
    $('#openaiTtsField').style.display = tts === 'openai' ? '' : 'none';
    var stt = $('#setSttEngine').value;
    $('#whisperModelField').style.display = stt === 'whisper' ? '' : 'none';
  }

  function saveApiSettings() {
    var s = state.settings;
    s.baseUrl = ($('#setBaseUrl').value.trim() || 'https://apimaster.ai/v1');
    s.apiKey = $('#setApiKey').value.trim();
    s.model = ($('#setModel').value.trim() || 'gpt-6.2-sol');
    s.fastModel = ($('#setFastModel').value.trim() || 'gpt-6-luna');
    saveSettings();
    toast('AI 연결 설정 저장됨');
  }

  function savePrefs() {
    var s = state.settings;
    s.ttsEngine = $('#setTtsEngine').value;
    s.webVoice = $('#setWebVoice').value;
    s.ttsModel = ($('#setTtsModel').value.trim() || 'gpt-4o-mini-tts');
    s.ttsVoice = $('#setTtsVoice').value;
    s.sttEngine = $('#setSttEngine').value;
    s.sttModel = ($('#setSttModel').value.trim() || 'whisper-1');
    s.autoRead = $('#setAutoRead').checked;
    s.autoListen = $('#setAutoListen').checked;
    s.autoSend = $('#setAutoSend').checked;
    s.theme = $('#setTheme').value;
    s.font = $('#setFont').value;
    saveSettings();
    toggleEngineFields();
    toast('설정 저장됨');
  }

  function testConnection() {
    var st = $('#connStatus');
    var key = $('#setApiKey').value.trim();
    var base = ($('#setBaseUrl').value.trim() || 'https://apimaster.ai/v1').replace(/\/+$/, '');
    if (!key) { setStatus(st, 'API 키를 먼저 입력해 주세요', 'error'); return; }
    setStatus(st, '<span class="spinner"></span>연결 확인 중…');
    fetch(base + '/models', { headers: { 'Authorization': 'Bearer ' + key } }).then(function (res) {
      return res.text().then(function (txt) {
        var data = null; try { data = JSON.parse(txt); } catch (e) { /* ignore */ }
        if (!res.ok) {
          var m = data && data.error ? (data.error.message || JSON.stringify(data.error)) : txt.slice(0, 160);
          throw new Error('HTTP ' + res.status + ': ' + m);
        }
        var n = data && data.data && data.data.length ? data.data.length : null;
        setStatus(st, '✅ 연결 성공' + (n ? ' · 모델 ' + n + '개 확인' : ''), 'ok');
      });
    }).catch(function (e) {
      setStatus(st, '❌ 연결 실패 — ' + esc(e.message || String(e)) + ' (주소·키를 확인해 주세요)', 'error');
    });
  }

  function exportData() {
    var payload = {
      app: 'hakkeut-voice', version: HK.VERSION, exportedAt: new Date().toISOString(),
      docs: state.docs, reviews: state.reviews
    };
    var blob = new Blob([JSON.stringify(payload)], { type: 'application/json' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = 'hakkeut-voice-backup-' + todayStr() + '.json';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 3000);
    toast('백업 파일을 내려받았어요');
  }

  function importData(file) {
    if (!file) return;
    file.text().then(function (txt) {
      var data = JSON.parse(txt);
      if (!data || !Array.isArray(data.docs) || !Array.isArray(data.reviews)) throw new Error('백업 파일 형식이 아니에요');
      if (!confirm('자료 ' + data.docs.length + '개, 복습 기록 ' + data.reviews.length + '개를 가져올까요?\n같은 ID가 있으면 덮어씁니다.')) return;
      var seq = Promise.resolve();
      data.docs.forEach(function (d) {
        seq = seq.then(function () {
          if (!d.id || !Array.isArray(d.pages) || !Array.isArray(d.chapters)) return;
          return idbPut('docs', d).then(function () {
            var i = state.docs.findIndex(function (x) { return x.id === d.id; });
            if (i >= 0) state.docs[i] = d; else state.docs.push(d);
          });
        });
      });
      data.reviews.forEach(function (r) {
        seq = seq.then(function () {
          if (!r.id) return;
          return idbPut('review', r).then(function () {
            var i = state.reviews.findIndex(function (x) { return x.id === r.id; });
            if (i >= 0) state.reviews[i] = r; else state.reviews.push(r);
          });
        });
      });
      return seq;
    }).then(function () {
      renderDocSelectors(); renderDocs(); renderReview(); updateDueBadge();
      toast('가져오기 완료');
    }).catch(function (e) {
      toast('가져오기 실패: ' + (e.message || e), 3600);
    });
  }

  function resetAll() {
    if (!confirm('모든 자료·복습 기록·설정을 지울까요? 되돌릴 수 없어요.')) return;
    if (!confirm('정말로 지울까요? 한 번 더 확인합니다.')) return;
    Promise.all([idbClear('docs'), idbClear('review')]).then(function () {
      try { localStorage.removeItem(LS_SETTINGS); localStorage.removeItem(LS_LASTDOC); } catch (e) { /* ignore */ }
      state.settings = Object.assign({}, DEFAULT_SETTINGS);
      state.docs = []; state.reviews = [];
      var sample = HK.makeSampleDoc();
      return idbPut('docs', sample).then(function () {
        state.docs.push(sample);
        applyPrefs(); renderSettings();
        return selectDoc(sample.id);
      });
    }).then(function () {
      updateDueBadge();
      toast('초기화 완료 — 샘플 자료가 다시 들어갔어요');
    });
  }

  /* ================================================================
     이벤트 연결
  ================================================================ */
  function bindEvents() {
    $$('.nav-btn').forEach(function (b) {
      b.addEventListener('click', function () {
        var tab = b.getAttribute('data-tab');
        if (tab === 'read') {
          var doc = curDoc();
          if (doc && !state.reader.sentences.length) loadReader(state.chapterId);
        }
        switchTab(tab);
      });
    });
    var ds = $('#docSelect');
    if (ds) ds.addEventListener('change', function () { selectDoc(ds.value); });
    var qs = $('#quizChapter'), rs = $('#readChapter');
    if (qs) qs.addEventListener('change', function () { setChapterSelection(qs.value); });
    if (rs) rs.addEventListener('change', function () { setChapterSelection(rs.value); });

    $$('#quizTypeChips .chip').forEach(function (c) {
      c.addEventListener('click', function () {
        state.quizType = c.getAttribute('data-type');
        $$('#quizTypeChips .chip').forEach(function (x) { x.classList.toggle('active', x === c); });
        toast(state.quizType === 'essay' ? '서술·구술형' : state.quizType === 'ox' ? 'O/X·단답형' : '혼합형');
      });
    });
    var bg = $('#btnGenerate'); if (bg) bg.addEventListener('click', function () { generateQuestion(); });
    var bnq = $('#btnNewQuestion'); if (bnq) bnq.addEventListener('click', function () { generateQuestion(); });
    var brq = $('#btnReadQuestion'); if (brq) brq.addEventListener('click', function () { speakQuizQuestion(); });
    var bca = $('#btnClearAnswer'); if (bca) bca.addEventListener('click', function () { $('#answerInput').value = ''; $('#answerInput').focus(); });
    var bsub = $('#btnSubmit'); if (bsub) bsub.addEventListener('click', function () { submitAnswer(); });
    var bmic = $('#btnMic'); if (bmic) bmic.addEventListener('click', function () { startListening('answer'); });
    var bai = $('#answerInput');
    if (bai) bai.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); submitAnswer(); }
    });

    var brm = $('#btnReaderMic'); if (brm) brm.addEventListener('click', function () { startListening('reader-cmd'); });
    var brs = $('#btnReadFromStart'); if (brs) brs.addEventListener('click', function () { readerPlay(0); });
    $$('#readHints .chip').forEach(function (c) {
      c.addEventListener('click', function () {
        var txt = c.getAttribute('data-cmd');
        executeReaderCommand(HK.parseVoiceCommand(txt), txt);
      });
    });
    var brsearch = $('#btnReadSearch'); if (brsearch) brsearch.addEventListener('click', readerSearch);
    var rsearch = $('#readSearch'); if (rsearch) rsearch.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); readerSearch(); } });

    var rtext = $('#readerText');
    if (rtext) rtext.addEventListener('click', function (e) {
      var sp = e.target.closest ? e.target.closest('.sent') : null;
      if (!sp) return;
      var i = parseInt(sp.getAttribute('data-i'), 10);
      if (isFinite(i)) {
        if (state.reader.playing) readerPlay(i);
        else { state.reader.idx = i; highlightCurrent(false); updateReaderUI(); }
      }
    });

    var bprev = $('#btnPrevPara'); if (bprev) bprev.addEventListener('click', function () { jumpPara(-1); });
    var bnext = $('#btnNextPara'); if (bnext) bnext.addEventListener('click', function () { jumpPara(1); });
    var bpp = $('#btnPlayPause'); if (bpp) bpp.addEventListener('click', readerPauseResume);
    var bsp = $('#btnSpeed'); if (bsp) bsp.addEventListener('click', function () { cycleSpeed(1); });
    var brep = $('#btnRepeat'); if (brep) brep.addEventListener('click', toggleRepeat);

    var bsr = $('#btnStartReview'); if (bsr) bsr.addEventListener('click', startReview);
    var dueList = $('#dueList');
    if (dueList) dueList.addEventListener('click', function (e) {
      var btn = e.target.closest ? e.target.closest('[data-due-id]') : null;
      if (btn) startReviewItem(btn.getAttribute('data-due-id'));
    });

    var pdfInput = $('#pdfInput');
    if (pdfInput) pdfInput.addEventListener('change', function () {
      handlePdfUpload(pdfInput.files);
      pdfInput.value = '';
    });
    var docList = $('#docList');
    if (docList) docList.addEventListener('click', function (e) {
      var use = e.target.closest ? e.target.closest('[data-use-doc]') : null;
      if (use) { selectDoc(use.getAttribute('data-use-doc')); return; }
      var del = e.target.closest ? e.target.closest('[data-del-doc]') : null;
      if (del) { deleteDoc(del.getAttribute('data-del-doc')); return; }
    });
    var chList = $('#chapterList');
    if (chList) {
      chList.addEventListener('click', function (e) {
        var read = e.target.closest ? e.target.closest('[data-read-ch]') : null;
        if (read) {
          var cid = read.getAttribute('data-read-ch');
          setChapterSelection(cid);
          switchTab('read');
          readerPlay(0);
          return;
        }
        var split = e.target.closest ? e.target.closest('[data-split-ch]') : null;
        if (split) { splitChapter(parseInt(split.getAttribute('data-split-ch'), 10)); return; }
        var merge = e.target.closest ? e.target.closest('[data-merge-ch]') : null;
        if (merge) { mergeChapter(parseInt(merge.getAttribute('data-merge-ch'), 10)); return; }
      });
      chList.addEventListener('change', function (e) {
        var inp = e.target.closest ? e.target.closest('[data-ch-title]') : null;
        if (inp) renameChapter(parseInt(inp.getAttribute('data-ch-title'), 10), inp.value);
      });
      chList.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' && e.target && e.target.matches && e.target.matches('[data-ch-title]')) {
          e.preventDefault(); e.target.blur();
        }
      });
    }
    var bredet = $('#btnRedetect'); if (bredet) bredet.addEventListener('click', redetectChapters);

    var bsave = $('#btnSaveSettings'); if (bsave) bsave.addEventListener('click', saveApiSettings);
    var btest = $('#btnTestConn'); if (btest) btest.addEventListener('click', testConnection);
    var btog = $('#btnToggleKey');
    if (btog) btog.addEventListener('click', function () {
      var inp = $('#setApiKey');
      inp.type = inp.type === 'password' ? 'text' : 'password';
      btog.textContent = inp.type === 'password' ? '보기' : '숨기기';
    });
    var bsavep = $('#btnSavePrefs'); if (bsavep) bsavep.addEventListener('click', savePrefs);
    var btts = $('#btnTestTts'); if (btts) btts.addEventListener('click', testTts);
    var ttsel = $('#setTtsEngine'); if (ttsel) ttsel.addEventListener('change', toggleEngineFields);
    var sttsel = $('#setSttEngine'); if (sttsel) sttsel.addEventListener('change', toggleEngineFields);

    var bexp = $('#btnExport'); if (bexp) bexp.addEventListener('click', exportData);
    var imp = $('#importInput');
    if (imp) imp.addEventListener('change', function () { importData(imp.files && imp.files[0]); imp.value = ''; });
    var breset = $('#btnReset'); if (breset) breset.addEventListener('click', resetAll);

    var reload = $('#btnReload');
    if (reload) reload.addEventListener('click', function () {
      if (window.__waitingSW) { window.__waitingSW.postMessage('SKIP_WAITING'); }
      else location.reload();
    });
  }

  /* ================================================================
     서비스 워커
  ================================================================ */
  function showUpdateBanner(worker) {
    window.__waitingSW = worker;
    var el = $('#updateBanner');
    if (el) el.hidden = false;
  }

  function registerSW() {
    if (!('serviceWorker' in navigator)) return;
    var refreshing = false;
    var hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      // 첫 설치(clients.claim) 때는 새로고침하지 않고, 기존 워커가 새 버전으로 교체될 때만 새로고침
      if (!hadController || refreshing) return;
      refreshing = true;
      location.reload();
    });
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('./sw.js').then(function (reg) {
        if (reg.waiting && navigator.serviceWorker.controller) showUpdateBanner(reg.waiting);
        reg.addEventListener('updatefound', function () {
          var nw = reg.installing;
          if (!nw) return;
          nw.addEventListener('statechange', function () {
            if (nw.state === 'installed' && navigator.serviceWorker.controller) showUpdateBanner(nw);
          });
        });
        document.addEventListener('visibilitychange', function () {
          if (document.visibilityState === 'visible') reg.update().catch(function () {});
        });
      }).catch(function (e) { console.warn('SW 등록 실패', e); });
    });
  }

  /* ================================================================
     시작
  ================================================================ */
  function init() {
    state.settings = loadSettings();
    applyPrefs();
    preloadVoices();
    bindEvents();
    setupMediaSession();
    registerSW();

    var tab = 'quiz';
    try {
      var m = /[?&]tab=([a-z]+)/.exec(location.search);
      if (m && ['quiz', 'read', 'review', 'docs', 'settings'].indexOf(m[1]) !== -1) tab = m[1];
    } catch (e) { /* ignore */ }

    Promise.all([idbAll('docs'), idbAll('review')]).then(function (res) {
      state.docs = res[0] || [];
      state.reviews = res[1] || [];
      if (!state.docs.length) {
        var sample = HK.makeSampleDoc();
        return idbPut('docs', sample).then(function () {
          state.docs.push(sample);
          return sample.id;
        });
      }
      var last = null;
      try { last = localStorage.getItem(LS_LASTDOC); } catch (e2) { /* ignore */ }
      return (last && docById(last)) ? last : state.docs[0].id;
    }).then(function (docId) {
      var st = state.settings;
      state.reader.speed = SPEEDS.indexOf(Number(st.readerSpeed)) !== -1 ? Number(st.readerSpeed) : 1.0;
      state.reader.repeat = false;
      selectDoc(docId);
      $('#readerControls').hidden = tab !== 'read';
      switchTab(tab);
      renderSettings();
      updateDueBadge();
      if (tab === 'read') loadReader(state.chapterId);
      window.__hkReady = true;
    }).catch(function (e) {
      console.error(e);
      toast('초기화 오류: ' + (e.message || e), 4000);
    });
  }

  // 테스트·디버깅용 노출 (민감정보 없음)
  window.HKApp = {
    state: state,
    selectDoc: selectDoc,
    setChapterSelection: setChapterSelection,
    generateQuestion: generateQuestion,
    submitAnswer: submitAnswer,
    loadReader: loadReader,
    readerPlay: readerPlay,
    executeReaderCommand: executeReaderCommand,
    renderSettings: renderSettings,
    applySelfRating: applySelfRating,
    startReviewItem: startReviewItem,
    handlePdfUpload: handlePdfUpload,
    createSampleFromPages: function (pages, outline) {
      var chs = HK.detectChapters(pages, outline || null);
      chs.forEach(function (c) { c.id = uid('ch'); });
      return {
        id: uid('doc'), name: '테스트 PDF', createdAt: Date.now(), pageCount: pages.length,
        pages: pages, chapters: chs, outline: outline || []
      };
    },
    refreshFromReader: function () { highlightCurrent(false); updateReaderUI(); },
    extractPdf: extractPdf
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
