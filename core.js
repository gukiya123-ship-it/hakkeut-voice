/* 하끝 구술 퀴즈 core v1.1.0 — 화면과 무관한 순수 로직(단원 분할·검색·채점 JSON 파싱·FSRS·읽기·음성명령·스캔PDF 감지·OCR 범위/병합/비용) */
(function (root) {
  'use strict';

  var VERSION = '1.1.0';
  var INTERVALS = [1, 3, 7, 14, 30];
  var DAY_MS = 24 * 60 * 60 * 1000;
  var AGAIN_MS = 10 * 60 * 1000;

  function clamp(n, a, b) { return Math.max(a, Math.min(b, n)); }

  function normalizeText(s) {
    return String(s == null ? '' : s)
      .replace(/\u00a0/g, ' ')
      .replace(/\r\n?/g, '\n')
      .replace(/[ \t]+/g, ' ')
      .replace(/[ \t]*\n[ \t]*/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  /* ---------------- 토크나이즈 ---------------- */
  function tokenize(q) {
    var low = String(q == null ? '' : q).toLowerCase()
      .replace(/[^0-9a-z가-힣ㄱ-ㅎㅏ-ㅣ]+/g, ' ');
    var parts = low.split(/\s+/);
    var out = [];
    for (var i = 0; i < parts.length; i++) {
      var t = parts[i].replace(/^(은|는|이|가|을|를|의|에|에서|로|으로|와|과|도|만)$/g, '');
      if (t.length >= 2 && out.indexOf(t) === -1) out.push(t);
    }
    return out;
  }

  function countOcc(hay, needle) {
    if (!needle) return 0;
    var n = 0, pos = 0;
    while (true) {
      var i = hay.indexOf(needle, pos);
      if (i === -1) break;
      n++;
      pos = i + needle.length;
    }
    return n;
  }

  function scoreText(text, tokens, phrase) {
    var low = String(text || '').toLowerCase();
    var s = 0;
    for (var i = 0; i < tokens.length; i++) {
      var t = tokens[i];
      var n = countOcc(low, t);
      if (n > 0) s += (1 + Math.min(n, 4) * 0.25) * Math.min(t.length, 6);
    }
    if (phrase && phrase.length >= 2 && low.indexOf(phrase) !== -1) s += 6;
    return s;
  }

  /* ---------------- 단원 자동 분할 ---------------- */
  var STRONG_PATTERNS = [
    { re: /^제\s*(\d{1,2})\s*장(?:\s*[.:：\-–]?\s*(.*))?$/, kind: 'num' },
    { re: /^제\s*(\d{1,2})\s*편(?:\s*[.:：\-–]?\s*(.*))?$/, kind: 'num' },
    { re: /^\[?\s*(\d{1,2})\s*단원\s*\]?(?:\s*[.:：\-–]?\s*(.*))?$/, kind: 'num' },
    { re: /^chapter\s*(\d{1,2})\s*[.:：\-–]?\s*(.*)$/i, kind: 'num' },
    { re: /^part\s*(\d{1,2})\s*[.:：\-–]?\s*(.*)$/i, kind: 'num' },
    { re: /^(\d{1,2})\s*장\s+([^\s].{0,40})$/, kind: 'num' },
    { re: /^([ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩ]{1,2})\s*[.．]\s*(\S.{0,40})$/, kind: 'roman' }
  ];
  var WEAK_PATTERNS = [
    { re: /^0?(\d{1,2})\s*[.．]\s*(\S.{0,32})$/, kind: 'num' }
  ];
  var SKIP_TITLE = /^(목차|차례|contents|table of contents|표지|cover|머리말|서문|일러두기)$/i;

  function cleanTitle(t) {
    t = String(t || '').replace(/\s+/g, ' ').replace(/^[\s.:：\-–·•]+|[\s.:：\-–·•]+$/g, '');
    return t.slice(0, 80);
  }

  function matchHeading(line) {
    for (var i = 0; i < STRONG_PATTERNS.length; i++) {
      var m = STRONG_PATTERNS[i].re.exec(line);
      if (m) return { num: m[1], title: cleanTitle(m[2] || ''), kind: STRONG_PATTERNS[i].kind, weak: false };
    }
    return null;
  }

  function matchWeakHeading(line) {
    // 문장처럼 끝나거나 너무 짧은 번호 항목은 제외
    if (/[.?!。？！]$/.test(line)) return null;
    if (/\s{2,}/.test(line)) return null;
    for (var i = 0; i < WEAK_PATTERNS.length; i++) {
      var m = WEAK_PATTERNS[i].re.exec(line);
      if (m) {
        var title = cleanTitle(m[2]);
        if (title.length < 2 || SKIP_TITLE.test(title)) return null;
        // 항목 번호처럼 보이는 흔한 표현 제외
        if (/^(가|나|다|라|마|바|사|아|자|차|카|타|파|하)\b/.test(title)) return null;
        return { num: m[1], title: title, kind: 'num', weak: true };
      }
    }
    return null;
  }

  function splitNonEmptyLines(text) {
    return String(text || '').split(/\n+/).map(function (l) { return l.trim(); }).filter(Boolean);
  }

  function romanToNum(r) {
    var map = { 'Ⅰ': 1, 'Ⅱ': 2, 'Ⅲ': 3, 'Ⅳ': 4, 'Ⅴ': 5, 'Ⅵ': 6, 'Ⅶ': 7, 'Ⅷ': 8, 'Ⅸ': 9, 'Ⅹ': 10 };
    return map[r] || parseInt(r, 10) || 0;
  }

  function chaptersFromStarts(starts, pageCount, pages) {
    var chapters = [];
    starts.sort(function (a, b) { return a.page - b.page; });
    // 같은 페이지에 여러 제목이면 첫 번째만
    var uniq = [];
    for (var i = 0; i < starts.length; i++) {
      if (!uniq.length || uniq[uniq.length - 1].page !== starts[i].page) uniq.push(starts[i]);
    }
    for (var j = 0; j < uniq.length; j++) {
      var end = j + 1 < uniq.length ? Math.max(uniq[j].page, uniq[j + 1].page - 1) : pageCount;
      chapters.push({ title: uniq[j].title || ('단원 ' + (j + 1)), startPage: uniq[j].page, endPage: end });
    }
    if (uniq.length && uniq[0].page > 1) {
      var frontLen = 0;
      for (var p = 1; p < uniq[0].page; p++) {
        var pg = pages.filter(function (x) { return x.page === p; })[0];
        frontLen += pg ? pg.text.trim().length : 0;
      }
      if (frontLen > 20) chapters.unshift({ title: '도입부', startPage: 1, endPage: uniq[0].page - 1 });
    }
    return chapters;
  }

  function detectChapters(pages, outline) {
    pages = (pages || []).filter(function (p) { return p && p.text != null; })
      .map(function (p) { return { page: Number(p.page), text: String(p.text) }; })
      .sort(function (a, b) { return a.page - b.page; });
    if (!pages.length) return [];
    var pageCount = pages[pages.length - 1].page;

    // 1) PDF 북마크(목차) 우선
    if (outline && outline.length >= 2) {
      var items = [];
      for (var i = 0; i < outline.length; i++) {
        var o = outline[i];
        if (!o || !o.title) continue;
        var pg = Number(o.page);
        if (!isFinite(pg) || pg < 1 || pg > pageCount) continue;
        var title = cleanTitle(o.title);
        if (!title || SKIP_TITLE.test(title)) continue;
        if (items.length && items[items.length - 1].page === pg) continue;
        items.push({ page: pg, title: title });
      }
      items.sort(function (a, b) { return a.page - b.page; });
      if (items.length >= 2) return chaptersFromStarts(items, pageCount, pages);
    }

    // 2) 줄 패턴
    var strong = [];
    var weak = [];
    for (var pi = 0; pi < pages.length; pi++) {
      var lines = splitNonEmptyLines(pages[pi].text);
      var picked = false;
      for (var li = 0; li < lines.length && li < 8; li++) {
        var m = matchHeading(lines[li]);
        if (m && !SKIP_TITLE.test(m.title)) {
          strong.push({ page: pages[pi].page, num: m.kind === 'roman' ? romanToNum(m.num) : parseInt(m.num, 10) || 0, title: m.title, weak: false });
          picked = true;
          break;
        }
      }
      if (picked) continue;
      // 약한 패턴은 페이지 첫 몇 줄에서만
      for (var lj = 0; lj < lines.length && lj < 3; lj++) {
        var w = matchWeakHeading(lines[lj]);
        if (w && !SKIP_TITLE.test(w.title)) {
          weak.push({ page: pages[pi].page, num: parseInt(w.num, 10) || 0, title: w.title, weak: true });
          break;
        }
      }
    }

    function dedupeSeq(list) {
      list.sort(function (a, b) { return a.page - b.page; });
      var out = [];
      for (var k = 0; k < list.length; k++) {
        if (!out.length) { out.push(list[k]); continue; }
        var prev = out[out.length - 1];
        if (list[k].page === prev.page) continue;
        // 번호가 0이 아니면 단조 증가하는 항목만 채택
        if (prev.num > 0 && list[k].num > 0 && list[k].num <= prev.num) continue;
        out.push(list[k]);
      }
      return out;
    }

    var seq = dedupeSeq(strong);
    if (seq.length < 2) {
      var seqW = dedupeSeq(strong.concat(weak));
      if (seqW.length >= 2 && seqW.length >= seq.length) seq = seqW;
    }
    if (seq.length >= 1) {
      return chaptersFromStarts(seq.map(function (s, idx) {
        return { page: s.page, title: s.title || ('단원 ' + (idx + 1)) };
      }), pageCount, pages);
    }
    return [{ title: '전체 (' + pageCount + '쪽)', startPage: pages[0].page, endPage: pageCount }];
  }

  /* ---------------- 단원/PDF 청크 ---------------- */
  function chapterPages(doc, chapter) {
    if (!doc || !doc.pages) return [];
    var a = chapter ? chapter.startPage : 1;
    var b = chapter ? chapter.endPage : 999999;
    return doc.pages.filter(function (p) { return p.page >= a && p.page <= b; });
  }

  function pagesText(pages) {
    return (pages || []).map(function (p) { return p.text || ''; }).join('\n\n');
  }

  function chapterText(doc, chapter) {
    return pagesText(chapterPages(doc, chapter));
  }

  function chunkPages(pages, maxChars) {
    maxChars = maxChars || 900;
    var chunks = [];
    for (var i = 0; i < (pages || []).length; i++) {
      var pg = pages[i];
      var text = normalizeText(pg.text);
      if (!text) continue;
      if (text.length <= maxChars) {
        chunks.push({ page: pg.page, idx: 0, text: text });
        continue;
      }
      var start = 0, idx = 0;
      while (start < text.length) {
        var end = Math.min(text.length, start + maxChars);
        if (end < text.length) {
          var cut = text.lastIndexOf('\n', end);
          if (cut < start + maxChars * 0.5) cut = text.lastIndexOf(' ', end);
          if (cut < start + maxChars * 0.5) cut = end;
          end = cut;
        }
        chunks.push({ page: pg.page, idx: idx++, text: text.slice(start, end).trim() });
        start = end + 1;
        if (start >= text.length) break;
      }
    }
    return chunks;
  }

  function searchChunks(chunks, query, topK) {
    topK = topK || 4;
    var tokens = tokenize(query);
    var phrase = String(query || '').toLowerCase().trim();
    var scored = [];
    for (var i = 0; i < (chunks || []).length; i++) {
      var s = tokens.length ? scoreText(chunks[i].text, tokens, phrase) : 1;
      if (s > 0) scored.push({ chunk: chunks[i], score: s, order: i });
    }
    scored.sort(function (a, b) { return b.score - a.score || a.order - b.order; });
    return scored.slice(0, topK);
  }

  /* ---------------- 읽어주기(리더) 문장 분리 ---------------- */
  function splitSentenceText(line) {
    var out = [];
    var buf = '';
    var ends = '.!?。？！';
    for (var i = 0; i < line.length; i++) {
      var ch = line[i];
      buf += ch;
      if (ends.indexOf(ch) !== -1) {
        // 다음 글자가 공백/끝이면 문장 경계, 소수점·약어 보호
        var next = line[i + 1];
        var prev = line[i - 1];
        var isAbbrev = ch === '.' && /\d/.test(prev || '') && /\d/.test(next || '');
        if (!isAbbrev && (next === undefined || next === ' ' || next === '\t')) {
          var t = buf.trim();
          if (t) out.push(t);
          buf = '';
        }
      }
    }
    var rest = buf.trim();
    if (rest) out.push(rest);
    if (!out.length && line.trim()) out.push(line.trim());
    return out;
  }

  function hardSplitLong(s, maxLen) {
    maxLen = maxLen || 150;
    if (s.length <= maxLen) return [s];
    var out = [], start = 0;
    while (start < s.length) {
      var end = Math.min(s.length, start + maxLen);
      if (end < s.length) {
        var sp = s.lastIndexOf(' ', end);
        if (sp > start + maxLen * 0.5) end = sp;
      }
      out.push(s.slice(start, end).trim());
      start = end;
    }
    return out.filter(Boolean);
  }

  function buildReader(pages) {
    var sentences = [];
    var paragraphs = [];
    var para = -1;
    for (var i = 0; i < (pages || []).length; i++) {
      var pg = pages[i];
      var lines = String(pg.text || '').split(/\n+/);
      for (var li = 0; li < lines.length; li++) {
        var line = lines[li].replace(/\s+/g, ' ').trim();
        if (!line) continue;
        para++;
        var startIdx = sentences.length;
        var parts = splitSentenceText(line);
        for (var pi = 0; pi < parts.length; pi++) {
          var pieces = hardSplitLong(parts[pi], 160);
          for (var ki = 0; ki < pieces.length; ki++) {
            var t = pieces[ki].trim();
            if (!t) continue;
            sentences.push({ text: t, page: pg.page, para: para });
          }
        }
        if (sentences.length > startIdx) {
          paragraphs.push({ index: para, page: pg.page, start: startIdx, end: sentences.length - 1 });
        } else {
          para--;
        }
      }
    }
    return { sentences: sentences, paragraphs: paragraphs };
  }

  var STOP_WORDS = /(부분|파트|내용|쪽|페이지|부터|까지|좀|여기|그거|그\s*부분|읽어\s*줘|읽어줘|읽어\s*라|읽어라|읽어|읽어\s*주세요|읽어주세요|틀어줘|틀어|재생해줘|재생|들려줘|들려|설명해줘|설명해|찾아서|찾아|시작해|시작|해줘|줘)/g;

  function keywordFromCommand(raw) {
    return String(raw || '').replace(STOP_WORDS, ' ').replace(/\s+/g, ' ').trim();
  }

  function findInSentences(sentences, query) {
    var kw = keywordFromCommand(query);
    var tokens = tokenize(kw);
    var phrase = kw.toLowerCase().replace(/\s+/g, ' ').trim();
    if (!sentences || !sentences.length) return -1;
    if (!tokens.length) return -1;
    var best = -1, bestScore = 0;
    for (var i = 0; i < sentences.length; i++) {
      var s = scoreText(sentences[i].text, tokens, phrase);
      if (s <= 0) continue;
      // 이웃 문장과 이어서 나오는 표현이면 가산
      if (i + 1 < sentences.length) {
        var pair = sentences[i].text + ' ' + sentences[i + 1].text;
        if (phrase && pair.toLowerCase().indexOf(phrase) !== -1) s += 4;
      }
      if (s > bestScore) { bestScore = s; best = i; }
    }
    return best;
  }

  /* ---------------- 채점/문제 JSON 파싱 ---------------- */
  function extractJsonObject(text) {
    if (text && typeof text === 'object') return text;
    var s = String(text == null ? '' : text).trim();
    if (!s) return null;
    s = s.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
    var start = s.indexOf('{');
    if (start === -1) return null;
    var depth = 0, inStr = false, esc = false, end = -1;
    for (var i = start; i < s.length; i++) {
      var c = s[i];
      if (inStr) {
        if (esc) esc = false;
        else if (c === '\\') esc = true;
        else if (c === '"') inStr = false;
        continue;
      }
      if (c === '"') inStr = true;
      else if (c === '{') depth++;
      else if (c === '}') {
        depth--;
        if (depth === 0) { end = i; break; }
      }
    }
    var body = end !== -1 ? s.slice(start, end + 1) : s.slice(start);
    var tries = [body, body.replace(/,\s*([}\]])/g, '$1')];
    for (var t = 0; t < tries.length; t++) {
      try { return JSON.parse(tries[t]); } catch (e) { /* next */ }
    }
    // 스마트 따옴표 보정
    try {
      return JSON.parse(tries[1].replace(/[\u201c\u201d]/g, '"').replace(/[\u2018\u2019]/g, "'"));
    } catch (e2) { return null; }
  }

  function toStrArray(v) {
    if (v == null) return [];
    if (Array.isArray(v)) {
      var out = [];
      for (var i = 0; i < v.length; i++) {
        var x = v[i];
        if (x == null) continue;
        if (typeof x === 'object') x = x.keyword || x.text || x.word || x.term || x.name || '';
        var t = String(x).trim();
        if (t && out.indexOf(t) === -1) out.push(t);
      }
      return out;
    }
    if (typeof v === 'string') {
      var parts = v.split(/[,、·;\n\/]+/);
      return toStrArray(parts);
    }
    var s = String(v).trim();
    return s ? [s] : [];
  }

  function parseEvidenceItem(item) {
    if (item == null) return null;
    if (typeof item === 'string') {
      var m = item.match(/^\s*(?:p\.?|페이지|page|쪽)\s*(\d+)\s*[:.\-–]?\s*(.*)$/i);
      var quote = (m ? m[2] : item).trim();
      var page = m ? parseInt(m[1], 10) : null;
      return quote ? { page: page, quote: quote } : null;
    }
    if (typeof item === 'object') {
      var rawPage = item.page != null ? item.page : (item.p != null ? item.p : (item.pageNumber != null ? item.pageNumber : item.쪽));
      var pg = rawPage != null ? parseInt(String(rawPage).replace(/[^0-9]/g, ''), 10) : null;
      if (!isFinite(pg)) pg = null;
      var q = String(item.quote || item.text || item.sentence || item.excerpt || item.content || '').trim();
      return q ? { page: pg, quote: q } : null;
    }
    return null;
  }

  function normalizeEvidence(v) {
    if (v == null) return [];
    var arr = Array.isArray(v) ? v : [v];
    var out = [];
    for (var i = 0; i < arr.length; i++) {
      var e = parseEvidenceItem(arr[i]);
      if (e && e.quote) out.push(e);
    }
    return out.slice(0, 6);
  }

  function normalizeVerdict(v, score) {
    var s = String(v || '').trim();
    if (s) {
      if (/부분|partial|애매/i.test(s)) return '부분맞음';
      if (/다시|틀|오답|부족|wrong|again|incorrect/i.test(s)) return '다시';
      if (/맞|정답|correct|good|pass/i.test(s)) return '맞음';
    }
    if (score >= 85) return '맞음';
    if (score >= 60) return '부분맞음';
    return '다시';
  }

  function normalizeGrading(raw) {
    if (!raw || typeof raw !== 'object') return null;
    var scoreRaw = raw.score != null ? raw.score : (raw.points != null ? raw.points : raw.점수);
    var score = Number(String(scoreRaw != null ? scoreRaw : '').replace(/[^0-9.\-]/g, ''));
    if (!isFinite(score)) score = 0;
    score = clamp(Math.round(score), 0, 100);
    var hit = toStrArray(raw.hit_keywords != null ? raw.hit_keywords : (raw.hit != null ? raw.hit : (raw.맞춘_키워드 != null ? raw.맞춘_키워드 : raw.matched)));
    var missed = toStrArray(raw.missed_keywords != null ? raw.missed_keywords : (raw.missed != null ? raw.missed : (raw.빠진_키워드 != null ? raw.빠진_키워드 : raw.missing)));
    var evidence = normalizeEvidence(raw.evidence != null ? raw.evidence : (raw.근거 != null ? raw.근거 : (raw.quotes != null ? raw.quotes : raw.source)));
    var modelAnswer = String(raw.model_answer != null ? raw.model_answer : (raw.modelAnswer != null ? raw.modelAnswer : (raw.모범답변 != null ? raw.모범답변 : (raw.answer || '')))).trim();
    var feedback = String(raw.feedback != null ? raw.feedback : (raw.comment != null ? raw.comment : (raw.총평 != null ? raw.총평 : (raw.summary || '')))).trim();
    var verdict = normalizeVerdict(raw.verdict != null ? raw.verdict : (raw.result != null ? raw.result : raw.판정), score);
    return {
      score: score,
      verdict: verdict,
      hit_keywords: hit,
      missed_keywords: missed,
      evidence: evidence,
      model_answer: modelAnswer,
      feedback: feedback
    };
  }

  function parseGradingJSON(text) {
    var obj = extractJsonObject(text);
    if (!obj || typeof obj !== 'object') return null;
    // 한 겹 감싼 경우({grading:{...}})
    if (!('score' in obj) && obj.grading && typeof obj.grading === 'object') obj = obj.grading;
    var g = normalizeGrading(obj);
    if (!g) return null;
    var hasContent = ('score' in obj) || ('points' in obj) || ('점수' in obj) || g.hit_keywords.length || g.missed_keywords.length || g.evidence.length || g.model_answer || g.feedback;
    return hasContent ? g : null;
  }

  function normalizeQType(t) {
    var s = String(t || '').toLowerCase();
    if (/ox|o\/x|o-x|단답|true|false/.test(s)) return 'ox';
    if (/short|단답|용어/.test(s)) return 'short';
    if (/essay|서술|구술|논술/.test(s)) return 'essay';
    return '';
  }

  function parseQuestionJSON(text, fallbackType) {
    var obj = extractJsonObject(text);
    if (obj && typeof obj === 'object') {
      if (obj.question && typeof obj.question === 'object') obj = obj.question;
      if (obj.quiz && typeof obj.quiz === 'object') obj = obj.quiz;
    }
    var q = '';
    var type = '';
    var points = [];
    var pages = [];
    if (obj && typeof obj === 'object' && (obj.question || obj.q || obj.문제)) {
      q = String(obj.question != null ? obj.question : (obj.q != null ? obj.q : obj.문제)).trim();
      type = normalizeQType(obj.type != null ? obj.type : obj.유형);
      points = toStrArray(obj.answer_points != null ? obj.answer_points : (obj.key_points != null ? obj.key_points : (obj.points != null ? obj.points : (obj.answer != null ? obj.answer : obj.핵심포인트))));
      var sp = obj.source_pages != null ? obj.source_pages : (obj.pages != null ? obj.pages : obj.페이지);
      pages = (Array.isArray(sp) ? sp : (sp != null ? [sp] : [])).map(function (x) { return parseInt(String(x).replace(/[^0-9]/g, ''), 10); }).filter(function (n) { return isFinite(n) && n > 0; });
    } else {
      var plain = String(text == null ? '' : text).replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
      if (!plain) return null;
      q = plain.slice(0, 600);
    }
    if (!q) return null;
    return { type: type || fallbackType || 'essay', question: q, answer_points: points, source_pages: pages };
  }

  /* ---------------- FSRS-lite (1→3→7→14→30일) ---------------- */
  function ratingFromScore(score) {
    if (score >= 85) return 'good';
    if (score >= 60) return 'hard';
    return 'again';
  }

  function nextReview(prev, rating, now) {
    now = now || Date.now();
    var st = prev || {};
    var step = typeof st.step === 'number' ? st.step : -1;
    var ease = typeof st.ease === 'number' ? st.ease : 2.5;
    var lapses = st.lapses || 0;
    var reps = (st.reps || 0) + 1;
    var intervalDays, due;
    if (rating === 'again') {
      step = 0;
      ease = Math.max(1.3, ease - 0.2);
      lapses++;
      intervalDays = 0;
      due = now + AGAIN_MS;
    } else if (rating === 'hard') {
      step = Math.max(0, Math.min(step, INTERVALS.length - 1));
      ease = Math.max(1.3, ease - 0.05);
      intervalDays = INTERVALS[step];
      due = now + intervalDays * DAY_MS;
    } else if (rating === 'easy') {
      step = Math.min(Math.max(step, 0) + 2, INTERVALS.length - 1);
      ease = Math.min(3.2, ease + 0.15);
      intervalDays = INTERVALS[step];
      due = now + intervalDays * DAY_MS;
    } else {
      step = Math.min(step + 1, INTERVALS.length - 1);
      intervalDays = INTERVALS[step];
      due = now + intervalDays * DAY_MS;
    }
    return {
      step: step,
      ease: Math.round(ease * 100) / 100,
      intervalDays: intervalDays,
      due: due,
      lapses: lapses,
      reps: reps,
      lastRating: rating,
      lastReviewedAt: now
    };
  }

  function isDue(item, now) {
    if (!item || !item.due) return false;
    return item.due <= (now || Date.now());
  }

  function dueToday(item, now) {
    if (!item || !item.due) return false;
    now = now || Date.now();
    var d = new Date(now);
    d.setHours(23, 59, 59, 999);
    return item.due <= d.getTime();
  }

  /* ---------------- 음성 명령 파서 ---------------- */
  function parseKoreanNumber(s) {
    s = String(s || '').replace(/\s+/g, '');
    if (/^\d+$/.test(s)) return parseInt(s, 10);
    var map = { '영': 0, '공': 0, '일': 1, '이': 2, '삼': 3, '사': 4, '오': 5, '육': 6, '칠': 7, '팔': 8, '구': 9, '십': 10, '백': 100 };
    var total = 0, num = 0, any = false;
    for (var i = 0; i < s.length; i++) {
      var v = map[s[i]];
      if (v === undefined) continue;
      any = true;
      if (v === 10 || v === 100) {
        total += (num === 0 ? 1 : num) * v;
        num = 0;
      } else {
        num = num * 10 + v;
      }
    }
    return any ? total + num : NaN;
  }

  function parseVoiceCommand(text) {
    var raw = String(text == null ? '' : text).trim();
    var compact = raw.replace(/[\s,.!?~"'“”‘’]+/g, '');
    var res = { action: 'unknown', raw: raw };
    if (!compact) return res;

    if (/(멈춰|정지|스톱|그만|꺼줘|중지|일시정지|잠깐만)/.test(compact)) { res.action = 'pause'; return res; }
    if (/(빠르게|빨리|속도올려|속도올|더빠|한단계빠)/.test(compact)) { res.action = 'faster'; return res; }
    if (/(느리게|천천히|속도줄여|속도줄|더느|한단계느)/.test(compact)) { res.action = 'slower'; return res; }

    var numTok = '(\\d{1,3}|[영공일이삼사오육칠팔구십백]{1,8})';
    var mChapter = compact.match(new RegExp('제?' + numTok + '(?:단원|번째단원|챕터|chapter|파트|편|장)(?:부터|전체|읽어|읽어줘|읽어라|시작|틀어|재생|보여|들려|해줘)?', 'i'));
    if (mChapter) {
      var cn = parseKoreanNumber(mChapter[1]);
      if (isFinite(cn) && cn > 0) { res.action = 'read-chapter'; res.chapter = cn; return res; }
    }
    var mPage = compact.match(new RegExp(numTok + '(?:페이지|페지|쪽|page|p\\.?)(?:부터|부터|까지|읽어|읽어줘|읽어라|틀어|재생|보여|들려|해줘)?', 'i'));
    if (!mPage) mPage = compact.match(new RegExp('(?:페이지|페지|쪽|page|p\\.?)' + numTok, 'i'));
    if (mPage) {
      var pn = parseKoreanNumber(mPage[1]);
      if (isFinite(pn) && pn > 0) { res.action = 'read-page'; res.page = pn; return res; }
    }
    if (/(다음문단|다음거|다음으로|다음줄|다음|넘겨)/.test(compact)) { res.action = 'next'; return res; }
    if (/(이전문단|이전거|앞문단|뒤로|전으로|이전|앞으로가)/.test(compact)) { res.action = 'prev'; return res; }

    if (/(읽어|읽어줘|읽어라|틀어|들려|재생|설명)/.test(compact)) {
      var kw = keywordFromCommand(raw).replace(/^(여기서|여기|그|좀|다시|이제|아까)\s+/g, '').trim();
      kw = kw.replace(/(이라고|라고|이라는|이라는|부분|파트|내용|쪽)$/g, '').trim();
      if (kw) { res.action = 'read-keyword'; res.keyword = kw; return res; }
    }
    res.action = 'unknown';
    return res;
  }

  /* ---------------- 프롬프트 ---------------- */
  function typeLabel(t) {
    if (t === 'ox') return 'O/X·단답형';
    if (t === 'short') return '단답형';
    if (t === 'mixed') return '혼합형(서술·구술형 또는 O/X·단답형 중 하나)';
    return '서술·구술형';
  }

  function buildQuestionMessages(chapterTitle, sourceText, type, opts) {
    opts = opts || {};
    var sys = '너는 CPA 회계감사 2차 구술 시험 출제자다. 사용자가 준 하끝/요약 원문에 근거해서만 문제를 낸다. 반드시 JSON 객체 하나만 출력하고 다른 말은 하지 않는다.';
    var user = '';
    user += '[단원] ' + (chapterTitle || '') + '\n';
    user += '[요청 유형] ' + typeLabel(type || 'essay') + '\n';
    if (type === 'ox' || type === 'mixed') {
      user += 'O/X·단답형은 원문의 핵심 명제 하나를 참/거짓 판단 문장으로 제시하거나, 핵심 용어/금액을 한 단어로 답하게 한다.\n';
    }
    if (type === 'essay' || type === 'mixed') {
      user += '서술·구술형은 "~을 설명하시오", "~의 요건을 모두 쓰시오", "~(N가지)를 서술하시오"처럼 말로 읊을 수 있게 묻는다. 원문에 있는 개수(N가지)를 그대로 지킨다.\n';
    }
    if (opts.avoid) user += '[이전에 낸 문제 — 같은 각도 반복 금지] ' + opts.avoid + '\n';
    user += '\n[하끝 원문]\n' + String(sourceText || '').slice(0, 9000) + '\n';
    user += '\n[출력 JSON 스키마]\n';
    user += '{"type":"essay|ox|short","question":"문제 문장","answer_points":["채점 때 반드시 들어 있어야 할 핵심 키워드·표현(3~7개)"],"source_pages":[원문 쪽 번호(숫자)]}\n';
    user += '문제는 한 개만. question에는 정답이나 해설을 넣지 말 것. answer_points는 원문 표현 그대로 짧게. JSON 외 텍스트 금지.';
    return [
      { role: 'system', content: sys },
      { role: 'user', content: user }
    ];
  }

  function buildGradingMessages(params) {
    var p = params || {};
    var sys = '너는 CPA 회계감사 2차 서술형 채점관이다. 아래 [하끝 원문]과 [핵심 포인트]만 기준으로 엄격하게 채점한다. 원문에 없는 내용을 지어내지 말고, 근거 문장은 반드시 [하끝 원문]에 실제로 있는 문장을 쪽 번호와 함께 발췌한다. 반드시 JSON 객체 하나만 출력한다.';
    var user = '';
    user += '[단원] ' + (p.chapterTitle || '') + '\n';
    user += '[문제 유형] ' + typeLabel(p.type || 'essay') + '\n';
    user += '[문제]\n' + (p.question || '') + '\n';
    if (p.answer_points && p.answer_points.length) user += '[핵심 포인트(참고)]\n- ' + p.answer_points.join('\n- ') + '\n';
    user += '\n[하끝 원문 발췌 — 쪽 번호 포함]\n' + String(p.context || '').slice(0, 7000) + '\n';
    user += '\n[사용자 답변 — 음성 인식 결과라 동음이의어 오타가 있을 수 있으니 뜻이 통하면 인정]\n' + (p.answer || '(무응답)') + '\n';
    user += '\n[채점 규칙]\n';
    user += '1) score: 0~100 정수. 핵심 포인트를 모두 정확히 말했으면 90 이상, 대부분 맞지만 일부 빠짐 60~84, 핵심이 빠지거나 틀림 60 미만.\n';
    user += '2) verdict: "맞음"(85~100) / "부분맞음"(60~84) / "다시"(0~59) 중 하나.\n';
    user += '3) hit_keywords: 답변에 실제로 들어간 필수 키워드 배열. missed_keywords: 반드시 말했어야 하는데 빠진 필수 키워드 배열(원문 표현 그대로).\n';
    user += '4) evidence: [{"page": 쪽번호 숫자, "quote": "원문에서 그대로 발췌한 문장"}] 최대 3개.\n';
    user += '5) model_answer: 원문 기준의 모범 답변(보완 완성본). 시험에서 말하듯 자연스러운 한국어 3~6문장.\n';
    user += '6) feedback: 한두 문장 총평 + 무엇을 보완하면 좋을지.\n';
    user += '\n[출력 JSON 스키마]\n{"score":0,"verdict":"맞음|부분맞음|다시","hit_keywords":[],"missed_keywords":[],"evidence":[{"page":0,"quote":""}],"model_answer":"","feedback":""}\nJSON 외 텍스트 금지.';
    return [
      { role: 'system', content: sys },
      { role: 'user', content: user }
    ];
  }

  /* ---------------- 스캔 PDF 감지 · OCR (v1.1.0) ---------------- */
  var MIN_PAGE_TEXT = 20;
  var OCR_VIEW_MAX_SIDE = 1800;
  var OCR_TOKEN_EST = { in: 1400, out: 1600 };
  // APIMaster 실측 단가 ($/1M tokens): gpt-6-luna #275 $0.028/$0.1407, gpt-6.2-sol #392 $0.1073/$0.5366
  var OCR_PRICE_PER_M = {
    'gpt-6-luna': { in: 0.028, out: 0.1407 },
    'gpt-6.2-sol': { in: 0.1073, out: 0.5366 }
  };
  var OCR_SECONDS_PER_PAGE = { 'gpt-6-luna': 9, 'gpt-6.2-sol': 14, tesseract: 5 };

  function analyzeScanPages(pages) {
    var list = (pages || []).filter(function (p) { return p && p.page != null; }).map(function (p) {
      return { page: Number(p.page), text: String(p.text || ''), ocr: p.ocr === true };
    }).sort(function (a, b) { return a.page - b.page; });
    var pageCount = list.length;
    var lowPages = [], needPages = [], totalChars = 0;
    for (var i = 0; i < list.length; i++) {
      var len = normalizeText(list[i].text).length;
      totalChars += len;
      if (len < MIN_PAGE_TEXT) {
        lowPages.push(list[i].page);
        if (!list[i].ocr) needPages.push(list[i].page);
      }
    }
    // 텍스트가 아예 없거나(전체 < 20자) 절반을 넘는 쪽이 20자 미만이면 스캔 PDF로 본다
    var scanned = pageCount > 0 && (lowPages.length === pageCount || (pageCount >= 2 && lowPages.length / pageCount > 0.5));
    return {
      pageCount: pageCount,
      lowPages: lowPages,
      needPages: needPages,
      textPages: pageCount - lowPages.length,
      scanPages: lowPages.length,
      scanned: scanned,
      totalChars: totalChars,
      avgChars: pageCount ? Math.round(totalChars / pageCount) : 0
    };
  }

  function summarizeOcr(pages) {
    var info = analyzeScanPages(pages);
    var done = 0;
    (pages || []).forEach(function (p) { if (p && p.ocr === true) done++; });
    return { pageCount: info.pageCount, ocrDone: done, remaining: info.needPages.length, lowPages: info.lowPages.length, textPages: info.textPages };
  }

  // "1-50" "31-40" "1,3,5-8" "1~50" "전체" → 쪽 번호 배열(자료 쪽수로 클램프)
  function parsePageRangeInput(text, pageCount) {
    pageCount = Number(pageCount) || 0;
    var raw = String(text == null ? '' : text).trim();
    if (!raw) return { ok: false, pages: [], error: '쪽 범위를 입력해 주세요. (예: 1-50)' };
    if (/^(전체|모두|전부|all)$/i.test(raw)) {
      var all = [];
      for (var a = 1; a <= pageCount; a++) all.push(a);
      return { ok: true, pages: all, error: '' };
    }
    var normalized = raw.replace(/[~–—∼]/g, '-');
    var tokens = normalized.split(/[\s,，]+/).filter(Boolean);
    if (!tokens.length) return { ok: false, pages: [], error: '쪽 범위를 입력해 주세요. (예: 1-50)' };
    var set = {};
    for (var i = 0; i < tokens.length; i++) {
      var tok = tokens[i];
      var m = /^(\d+)\s*-\s*(\d+)$/.exec(tok);
      if (m) {
        var s = parseInt(m[1], 10), e = parseInt(m[2], 10);
        if (s > e) { var tmp = s; s = e; e = tmp; }
        if (s > pageCount) return { ok: false, pages: [], error: '이 자료는 1~' + pageCount + '쪽까지 있어요.' };
        if (s < 1) s = 1;
        if (e > pageCount) e = pageCount;
        for (var p = s; p <= e; p++) set[p] = 1;
        continue;
      }
      if (/^\d+$/.test(tok)) {
        var n = parseInt(tok, 10);
        if (n < 1 || n > pageCount) return { ok: false, pages: [], error: '이 자료는 1~' + pageCount + '쪽까지 있어요. (' + tok + '쪽)' };
        set[n] = 1;
        continue;
      }
      return { ok: false, pages: [], error: '예: 1-50, 31-40, 1,3,5-8 형식으로 입력해 주세요.' };
    }
    var pages = Object.keys(set).map(Number).sort(function (x, y) { return x - y; });
    if (!pages.length) return { ok: false, pages: [], error: '선택된 쪽이 없어요.' };
    return { ok: true, pages: pages, error: '' };
  }

  // OCR이 필요한 쪽(20자 미만 · 아직 OCR 안 됨) 중 범위에 맞는 쪽만 고른다
  function selectOcrPages(pages, opts) {
    opts = opts || {};
    var info = analyzeScanPages(pages);
    var need = info.needPages;
    var mode = opts.mode || 'all';
    if (mode === 'all') return { ok: true, pages: need.slice(), error: '' };
    if (mode === 'first30') {
      return { ok: true, pages: need.filter(function (p) { return p <= 30; }), error: '' };
    }
    if (mode === 'custom') {
      var pr = parsePageRangeInput(opts.custom, info.pageCount);
      if (!pr.ok) return { ok: false, pages: [], error: pr.error };
      var set = {};
      pr.pages.forEach(function (p) { set[p] = 1; });
      var picked = need.filter(function (p) { return set[p]; });
      if (!picked.length) return { ok: false, pages: [], error: '선택한 범위에 OCR이 필요한 쪽이 없어요. (이미 글자가 있는 쪽이거나 범위 밖)' };
      return { ok: true, pages: picked, error: '' };
    }
    return { ok: false, pages: [], error: '알 수 없는 범위 선택이에요.' };
  }

  function buildOcrMessages(pageNum, imageDataUrl) {
    var prompt = '이 교재 페이지의 모든 한글/영문/번호/표/기호를 빠짐없이 원문 그대로 옮겨 적어줘. 요약·해설 금지.';
    var sys = '너는 한국 회계감사 교재(하끝)의 스캔 페이지를 판독하는 OCR 엔진이다. 이미지에 실제로 보이는 글자만 빠짐없이 옮겨 적는다. 표는 행·열을 줄 단위로 풀어 쓰고, 문항 번호·보기 기호·쪽 번호·각주도 포함한다. 설명·인사말·마크다운 코드블록 없이 페이지 본문 텍스트만 출력한다.';
    return [
      { role: 'system', content: sys },
      {
        role: 'user',
        content: [
          { type: 'text', text: '[' + pageNum + '쪽] ' + prompt },
          { type: 'image_url', image_url: { url: String(imageDataUrl || ''), detail: 'high' } }
        ]
      }
    ];
  }

  function normalizeOcrText(raw) {
    var s = String(raw == null ? '' : raw);
    s = s.replace(/^\s*```(?:text|txt|markdown|md|ocr)?\s*\n?/i, '').replace(/\n?```\s*$/i, '');
    s = normalizeText(s);
    if (!s) return '';
    var lines = s.split('\n');
    if (lines.length > 1) {
      var first = lines[0].trim();
      if (/^(다음은|아래는|이 페이지는).*(원문|내용|텍스트|글자)/.test(first) &&
          /(:|입니다\.?|옮겼습니다\.?|옮긴 것입니다\.?|정리했습니다\.?)$/.test(first) && first.length < 80) {
        lines.shift();
        s = normalizeText(lines.join('\n'));
      }
    }
    return s;
  }

  // PDF 쪽(pt) → OCR용 캔버스 크기: 긴 변 최대 1800px, 너무 작은 쪽은 키움
  function computeRenderTarget(width, height, maxLongSide) {
    maxLongSide = Number(maxLongSide) || OCR_VIEW_MAX_SIDE;
    var w = Math.max(1, Number(width) || 1);
    var h = Math.max(1, Number(height) || 1);
    var longSide = Math.max(w, h);
    var scale = maxLongSide / longSide;
    if (longSide < 600) scale = 1200 / longSide;
    scale = Math.min(scale, 4);
    scale = Math.max(scale, 0.1);
    scale = Math.round(scale * 1000) / 1000;
    var outW = Math.max(1, Math.round(w * scale));
    var outH = Math.max(1, Math.round(h * scale));
    var maxOut = Math.max(outW, outH);
    if (maxOut > maxLongSide) {
      if (outW === maxOut) outW = maxLongSide; else outH = maxLongSide;
    }
    return { scale: scale, width: outW, height: outH };
  }

  function estimateOcrCost(pageCount, engine, model) {
    var n = Math.max(0, Number(pageCount) || 0);
    var eng = engine === 'tesseract' ? 'tesseract' : 'vision';
    var m = model || 'gpt-6-luna';
    if (eng === 'tesseract') {
      var secT = n * OCR_SECONDS_PER_PAGE.tesseract;
      return {
        engine: eng, model: 'tesseract-kor+eng', pageCount: n, perPageUsd: 0, usd: 0,
        inTokens: 0, outTokens: 0, minutes: Math.round(secT / 6) / 10
      };
    }
    var price = OCR_PRICE_PER_M[m] || OCR_PRICE_PER_M['gpt-6.2-sol'];
    var inTok = OCR_TOKEN_EST.in, outTok = OCR_TOKEN_EST.out;
    var perPage = (inTok * price.in + outTok * price.out) / 1000000;
    var secPerPage = OCR_SECONDS_PER_PAGE[m] || OCR_SECONDS_PER_PAGE['gpt-6.2-sol'];
    var totalSec = Math.ceil(n / 3) * secPerPage;
    return {
      engine: eng, model: m, pageCount: n,
      perPageUsd: Math.round(perPage * 1e8) / 1e8,
      usd: Math.round(perPage * n * 1e8) / 1e8,
      inTokens: inTok * n, outTokens: outTok * n,
      minutes: Math.round(totalSec / 6) / 10
    };
  }

  function ocrUsageCost(promptTokens, completionTokens, model) {
    var price = OCR_PRICE_PER_M[model] || OCR_PRICE_PER_M['gpt-6.2-sol'];
    var p = Math.max(0, Number(promptTokens) || 0);
    var c = Math.max(0, Number(completionTokens) || 0);
    return (p * price.in + c * price.out) / 1000000;
  }

  // OCR 결과를 페이지 배열에 반영(빈 쪽이어도 ocr 완료 표시)
  function applyOcrPage(pages, pageNum, text, meta) {
    var meta2 = meta || {};
    var num = Number(pageNum);
    var outText = normalizeText(text);
    return (pages || []).map(function (p) {
      if (!p || Number(p.page) !== num) return p;
      var np = Object.assign({}, p, { text: outText, ocr: true });
      if (meta2.engine) np.ocrEngine = meta2.engine;
      if (meta2.model) np.ocrModel = meta2.model;
      if (meta2.at) np.ocrAt = meta2.at;
      return np;
    });
  }

  // IndexedDB OCR 캐시(쪽별 기록)를 페이지 배열에 다시 합친다 — 이어하기·앱 재시작용
  function mergeOcrCache(pages, records) {
    var map = {};
    (records || []).forEach(function (r) {
      if (r && r.page != null) map[Number(r.page)] = r;
    });
    return (pages || []).map(function (p) {
      if (!p) return p;
      var r = map[Number(p.page)];
      if (!r) return p;
      var rt = normalizeText(r.text);
      var pt = normalizeText(p.text);
      if (p.ocr === true && pt.length >= rt.length) return p;
      if (p.ocr === true || pt.length < MIN_PAGE_TEXT) {
        var np = Object.assign({}, p, { text: rt, ocr: true });
        if (r.engine) np.ocrEngine = r.engine;
        if (r.model) np.ocrModel = r.model;
        if (r.at) np.ocrAt = r.at;
        return np;
      }
      return p;
    });
  }

  /* ---------------- 내장 샘플(직접 작성) ---------------- */
  function makeSampleDoc(now) {
    now = now || Date.now();
    var pages = [
      { page: 1, text: '1단원 감사 목적과 경영진의 책임\n\n감사의 목적은 재무제표가 모든 중요한 점에서 일반기업회계기준에 따라 작성되었는지에 대해 의견을 표명하는 것이다.\n경영진은 재무제표의 작성과 표시, 그리고 그러한 재무제표가 공정하게 표시되도록 내부통제를 설계하고 실행하며 유지할 책임이 있다.\n감사인은 감사계획을 수립하고 감사증거를 수집·평가하며 재무제표 표시의 적절성에 대한 의견을 형성할 책임이 있다.\n감사인의 의견은 합리적 확신을 제공하지만 절대적 확신을 제공하지는 않는다.\n감사위험은 중요왜곡표시위험과 적발위험으로 구성된다.' },
      { page: 2, text: '감사인이 통제위험을 낮게 평가할수록 필요한 실증절차의 범위는 줄어든다.\n감사인은 감사위험을 수용 가능한 낮은 수준으로 줄이기 위해 감사계획을 수립한다.\n재무제표에 중요한 불확실성이 존재하는 경우 감사인은 계속기업 관련 중요한 불확실성 문단을 보고한다.' },
      { page: 3, text: '2단원 감사증거와 위험평가\n\n충분성은 감사증거의 양을, 적합성은 감사증거의 질을 의미한다.\n감사증거의 신뢰성이 높을수록 감사인이 필요로 하는 증거의 양은 줄어들 수 있다.\n표본감사는 모집단의 일부를 선택하여 검사하는 절차이며, 표본위험은 표본이 모집단을 대표하지 못할 위험이다.\n감사인은 외부 독립된 제3자로부터 직접 받은 감사증거를 내부에서 생성된 증거보다 더 신뢰한다.\n위험평가절차에는 경영진과의 문의, 분석적절차, 관찰 및 검사가 포함된다.\n감사인은 경영진의 문의만으로 통제의 운영효과성을 평가하기에 충분한 감사증거를 얻을 수 없다.' },
      { page: 4, text: '중요한 불확실성과 관련된 강조사항 문단은 감사인의 의견에 영향을 미치지 않는다.\n비교정보의 왜곡표시가 중요한 경우 감사인은 기타사항 문단을 사용한다.\n핵심감사사항은 상장기업의 재무제표 감사에서 감사인이 가장 중요하게 판단한 사항이다.\n감사인은 핵심감사사항을 감사보고서의 핵심감사사항 섹션에 기술한다.' }
    ];
    var chapters = detectChapters(pages, null);
    for (var i = 0; i < chapters.length; i++) chapters[i].id = 'sample-ch-' + (i + 1);
    return {
      id: 'sample', name: '샘플 · 감사 기초 (직접 작성)', sample: true, createdAt: now,
      pageCount: pages.length, pages: pages, chapters: chapters
    };
  }

  var api = {
    VERSION: VERSION,
    INTERVALS: INTERVALS,
    DAY_MS: DAY_MS,
    normalizeText: normalizeText,
    tokenize: tokenize,
    scoreText: scoreText,
    detectChapters: detectChapters,
    chapterPages: chapterPages,
    pagesText: pagesText,
    chapterText: chapterText,
    chunkPages: chunkPages,
    searchChunks: searchChunks,
    splitSentenceText: splitSentenceText,
    buildReader: buildReader,
    keywordFromCommand: keywordFromCommand,
    findInSentences: findInSentences,
    extractJsonObject: extractJsonObject,
    normalizeGrading: normalizeGrading,
    parseGradingJSON: parseGradingJSON,
    parseQuestionJSON: parseQuestionJSON,
    ratingFromScore: ratingFromScore,
    nextReview: nextReview,
    isDue: isDue,
    dueToday: dueToday,
    parseKoreanNumber: parseKoreanNumber,
    parseVoiceCommand: parseVoiceCommand,
    buildQuestionMessages: buildQuestionMessages,
    buildGradingMessages: buildGradingMessages,
    makeSampleDoc: makeSampleDoc,
    typeLabel: typeLabel,
    MIN_PAGE_TEXT: MIN_PAGE_TEXT,
    OCR_VIEW_MAX_SIDE: OCR_VIEW_MAX_SIDE,
    OCR_PRICE_PER_M: OCR_PRICE_PER_M,
    analyzeScanPages: analyzeScanPages,
    summarizeOcr: summarizeOcr,
    parsePageRangeInput: parsePageRangeInput,
    selectOcrPages: selectOcrPages,
    buildOcrMessages: buildOcrMessages,
    normalizeOcrText: normalizeOcrText,
    computeRenderTarget: computeRenderTarget,
    estimateOcrCost: estimateOcrCost,
    ocrUsageCost: ocrUsageCost,
    applyOcrPage: applyOcrPage,
    mergeOcrCache: mergeOcrCache
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.HKCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
