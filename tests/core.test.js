/* 하끝 구술 퀴즈 core 단위 테스트 — 브라우저(tests.html)와 quickjs(run_core_tests.py) 양쪽에서 실행 */
(function (root) {
  'use strict';

  function runCoreTests(HK) {
    var results = [];
    var passed = 0, failed = 0;
    function record(name, ok, detail) {
      results.push({ name: name, ok: !!ok, detail: ok ? '' : String(detail || '') });
      if (ok) passed++; else failed++;
    }
    function eq(name, actual, expected) {
      var a = JSON.stringify(actual), b = JSON.stringify(expected);
      record(name, a === b, 'got ' + a + ' expected ' + b);
    }
    function ok(name, cond, detail) { record(name, cond, detail); }
    function near(name, actual, expected, tol) {
      record(name, Math.abs(actual - expected) <= (tol || 0.001), 'got ' + actual + ' expected ' + expected);
    }

    /* 1) 단원 자동 분할 */
    var pagesA = [
      { page: 1, text: '머리말\n이 책은 회계감사 요약이다. 테스트용 도입부 문장.' },
      { page: 2, text: '제1장 감사와 인증\n\n감사의 개념을 설명한다.' },
      { page: 3, text: '감사인의 책임은 다음과 같다.' },
      { page: 4, text: '제2장 감사증거\n\n충분성과 적합성.' },
      { page: 5, text: '위험평가절차의 종류.' }
    ];
    var chA = HK.detectChapters(pagesA, null);
    eq('단원분할: 제N장 2개 + 도입부', chA.map(function (c) { return [c.title, c.startPage, c.endPage]; }),
      [['도입부', 1, 1], ['감사와 인증', 2, 3], ['감사증거', 4, 5]]);

    var outline = [
      { title: '목차', page: 1 },
      { title: '감사 개요', page: 2 },
      { title: '감사증거', page: 4 },
      { title: '감사보고', page: 6 }
    ];
    var pagesB = [1, 2, 3, 4, 5, 6, 7].map(function (n) { return { page: n, text: n === 1 ? '목차' : ('본문 ' + n) }; });
    var chB = HK.detectChapters(pagesB, outline);
    eq('단원분할: PDF 북마크 우선', chB.map(function (c) { return [c.title, c.startPage, c.endPage]; }),
      [['감사 개요', 2, 3], ['감사증거', 4, 5], ['감사보고', 6, 7]]);

    var pagesC = [
      { page: 1, text: '1단원 감사 목적\n내용' },
      { page: 2, text: '내용2' },
      { page: 3, text: '2단원 감사증거\n내용3' }
    ];
    eq('단원분할: N단원 패턴', HK.detectChapters(pagesC, null).map(function (c) { return [c.title, c.startPage, c.endPage]; }),
      [['감사 목적', 1, 2], ['감사증거', 3, 3]]);

    var pagesD = [
      { page: 1, text: 'Chapter 1 Audit Basics\nSome text' },
      { page: 2, text: 'more' },
      { page: 3, text: 'Chapter 2 Evidence\nmore' }
    ];
    eq('단원분할: Chapter 패턴', HK.detectChapters(pagesD, null).map(function (c) { return c.startPage; }), [1, 3]);

    var pagesE = [
      { page: 1, text: '01. 감사개요\n본문' },
      { page: 2, text: '본문 계속' },
      { page: 3, text: '02. 감사증거\n본문' }
    ];
    eq('단원분할: 01. 번호 패턴(약한 규칙)', HK.detectChapters(pagesE, null).map(function (c) { return [c.title, c.startPage]; }),
      [['감사개요', 1], ['감사증거', 3]]);

    var pagesF = [{ page: 1, text: '제목 없는 문서\n그냥 본문이다.' }, { page: 2, text: '계속 이어진다.' }];
    eq('단원분할: 패턴 없으면 전체 1단원', HK.detectChapters(pagesF, null).map(function (c) { return [c.title, c.startPage, c.endPage]; }),
      [['전체 (2쪽)', 1, 2]]);

    var pagesG = [
      { page: 1, text: '제1장 하나\n본문' },
      { page: 2, text: '제2장 둘\n본문' },
      { page: 3, text: '제3장 셋\n본문' }
    ];
    eq('단원분할: 제N장 제목 없음', HK.detectChapters(pagesG, null).map(function (c) { return c.title; }), ['하나', '둘', '셋']);
    eq('단원분할: 빈 입력', HK.detectChapters([], null), []);

    /* 2) 청크 검색 */
    var pagesS = [
      { page: 1, text: '감사의 목적은 재무제표에 대한 의견을 표명하는 것이다.' },
      { page: 2, text: '표본감사란 모집단의 일부를 선택하여 검사하는 절차이다. 표본위험은 표본이 모집단을 대표하지 못할 위험이다.' },
      { page: 3, text: '감사보고서에는 의견 문단과 근거 문단이 있다.' }
    ];
    var chunks = HK.chunkPages(pagesS, 40);
    ok('청크분할: maxChars 이하로 나뉨', chunks.length >= 3 && chunks.every(function (c) { return c.text.length <= 40; }), JSON.stringify(chunks.map(function (c) { return c.text.length; })));
    ok('청크분할: 쪽 번호 보존', chunks.some(function (c) { return c.page === 2; }));
    eq('청크검색: 표본감사 → 2쪽 최상위', HK.searchChunks(chunks, '표본감사')[0].chunk.page, 2);
    eq('청크검색: 의견 문단 → 3쪽', HK.searchChunks(chunks, '의견 문단')[0].chunk.page, 3);
    ok('청크검색: 없는 단어는 빈 결과', HK.searchChunks(chunks, '존재하지않는단어xyz').length === 0);
    var chunks2 = HK.chunkPages(pagesS, 500);
    eq('청크검색: 작은 글은 쪽당 1청크', chunks2.length, 3);
    ok('검색점수: 구문 보너스', HK.scoreText('표본감사 절차', ['표본감사'], '표본감사 절차') > HK.scoreText('표본감사 절차', ['표본감사'], ''));

    /* 3) 채점 JSON 파싱 */
    var fenced = '```json\n{"score": 92, "verdict": "맞음", "hit_keywords": ["합리적 확신", "절대적 확신"], "missed_keywords": ["내부통제"], "evidence": [{"page": 1, "quote": "감사인의 의견은 합리적 확신을 제공한다."}], "model_answer": "감사인의 의견은 합리적 확신을 제공하지만 절대적 확신은 아니다.", "feedback": "좋아요."}\n```';
    var g1 = HK.parseGradingJSON(fenced);
    ok('채점파싱: 코드펜스 제거', g1 && g1.score === 92 && g1.verdict === '맞음', JSON.stringify(g1));
    eq('채점파싱: 키워드 배열', g1.hit_keywords, ['합리적 확신', '절대적 확신']);
    eq('채점파싱: 빠진 키워드', g1.missed_keywords, ['내부통제']);
    eq('채점파싱: 근거 쪽', g1.evidence[0].page, 1);

    var koreanKeys = HK.parseGradingJSON('{"점수":"75점","판정":"부분맞음","맞춘_키워드":"충분성, 적합성","빠진_키워드":"신뢰성","근거":"p.12: 충분성은 양이다.","모범답변":"모범","총평":"보완 필요"}');
    ok('채점파싱: 한글 키 + "75점"', koreanKeys && koreanKeys.score === 75 && koreanKeys.verdict === '부분맞음', JSON.stringify(koreanKeys));
    eq('채점파싱: 콤마 문자열 분리', koreanKeys.hit_keywords, ['충분성', '적합성']);
    eq('채점파싱: 문자열 근거에서 쪽 추출', [koreanKeys.evidence[0].page, koreanKeys.evidence[0].quote], [12, '충분성은 양이다.']);

    var wrapped = HK.parseGradingJSON('앞 설명... {"grading": {"score": 40, "hit_keywords": [], "missed_keywords": ["적발위험"], "feedback": "다시"}} 뒤 설명');
    ok('채점파싱: 앞뒤 설명 + grading 래퍼', wrapped && wrapped.score === 40 && wrapped.verdict === '다시', JSON.stringify(wrapped));
    var trailing = HK.parseGradingJSON('{"score": 88, "hit_keywords": ["a",], "model_answer": "답",}');
    ok('채점파싱: 후행 콤마 보정', trailing && trailing.score === 88 && trailing.hit_keywords.length === 1, JSON.stringify(trailing));
    eq('채점파싱: 잘못된 입력은 null', HK.parseGradingJSON('점수가 높아요'), null);
    eq('채점파싱: 빈 입력은 null', HK.parseGradingJSON(''), null);
    var clamped = HK.normalizeGrading({ score: 150 });
    eq('채점파싱: 점수 0~100 클램프', clamped.score, 100);
    eq('채점파싱: 점수로 판정 유도(70)', HK.normalizeGrading({ score: 70 }).verdict, '부분맞음');
    eq('채점파싱: 점수로 판정 유도(30)', HK.normalizeGrading({ score: 30 }).verdict, '다시');
    ok('채점파싱: score 없는 객체 거부', HK.parseGradingJSON('{"foo":"bar"}') === null);

    /* 4) 문제 JSON 파싱 */
    var q1 = HK.parseQuestionJSON('```json\n{"type":"ox","question":"감사인의 의견은 절대적 확신을 제공한다. O/X","answer_points":["X","합리적 확신"],"source_pages":[1,2]}\n```');
    ok('문제파싱: O/X', q1 && q1.type === 'ox' && q1.answer_points.length === 2 && q1.source_pages[1] === 2, JSON.stringify(q1));
    var q2 = HK.parseQuestionJSON('{"type":"서술형","question":"감사위험의 구성요소를 쓰시오.","answer_points":"중요왜곡표시위험, 적발위험"}', 'essay');
    eq('문제파싱: 서술형 유형 + 문자열 포인트', [q2.type, q2.answer_points.length], ['essay', 2]);
    var q3 = HK.parseQuestionJSON('그냥 문제 문장만 왔다', 'mixed');
    ok('문제파싱: 일반 텍스트 폴백', q3 && q3.question === '그냥 문제 문장만 왔다' && q3.type === 'mixed');
    eq('문제파싱: 빈 입력 null', HK.parseQuestionJSON(''), null);

    /* 5) FSRS 간격 */
    var t0 = new Date(2026, 11, 25, 15, 0, 0).getTime();
    var s = { step: -1, ease: 2.5, lapses: 0, reps: 0 };
    var seq = [];
    for (var i = 0; i < 5; i++) { s = HK.nextReview(s, 'good', t0); seq.push(s.intervalDays); }
    eq('FSRS: 완벽 5회 → 1,3,7,14,30일', seq, [1, 3, 7, 14, 30]);
    var sGood = HK.nextReview({ step: 0 }, 'good', t0);
    eq('FSRS: 다음 복습 시각 = now + 3일', sGood.due, t0 + 3 * HK.DAY_MS);
    var sAgain = HK.nextReview(s, 'again', t0);
    ok('FSRS: 다시 → 10분 뒤 + step 0 + lapses+1', sAgain.intervalDays === 0 && sAgain.due === t0 + 10 * 60 * 1000 && sAgain.step === 0 && sAgain.lapses === 1, JSON.stringify(sAgain));
    var sHard = HK.nextReview({ step: 2 }, 'hard', t0);
    eq('FSRS: 애매 → 같은 단계 간격 유지(7일)', sHard.intervalDays, 7);
    var sEasy = HK.nextReview({ step: 0 }, 'easy', t0);
    eq('FSRS: 쉬움 → 두 단계 건너뜀(7일)', sEasy.intervalDays, 7);
    eq('FSRS점수→평가: 85 이상 good', HK.ratingFromScore(85), 'good');
    eq('FSRS점수→평가: 60~84 hard', HK.ratingFromScore(60), 'hard');
    eq('FSRS점수→평가: 59 이하 again', HK.ratingFromScore(59), 'again');
    ok('FSRS: due 지난 문항은 isDue', HK.isDue({ due: t0 - 1 }, t0) && !HK.isDue({ due: t0 + 1 }, t0));
    ok('FSRS: 오늘 밤까지 예정이면 dueToday', HK.dueToday({ due: t0 + 60 * 60 * 1000 }, t0) && !HK.dueToday({ due: t0 + 2 * HK.DAY_MS }, t0));

    /* 6) 읽어주기 문장 분리 + 키워드 찾기 */
    var reader = HK.buildReader([
      { page: 1, text: '1단원 감사개요\n\n표본감사는 모집단의 일부를 검사하는 절차이다. 감사인은 표본위험을 평가해야 한다.\n감사증거의 신뢰성이 높을수록 필요한 양은 줄어든다.' },
      { page: 2, text: '감사인의 의견은 합리적 확신을 제공한다. 3.5% 기준을 넘으면 중요하다.' }
    ]);
    ok('리더: 문장 분리 수', reader.sentences.length >= 6, JSON.stringify(reader.sentences.map(function (x) { return x.text; })));
    eq('리더: 첫 문장', reader.sentences[0].text, '1단원 감사개요');
    ok('리더: 소수점은 문장 경계로 자르지 않음', reader.sentences.some(function (x) { return x.text.indexOf('3.5%') === 0 || x.text.indexOf('3.5%') !== -1 && x.text.indexOf('합리적') !== -1; }), JSON.stringify(reader.sentences.slice(-2)));
    ok('리더: 쪽 번호 기록', reader.sentences[reader.sentences.length - 1].page === 2);
    ok('리더: 문단 목록', reader.paragraphs.length === 4 && reader.paragraphs[0].start === 0, JSON.stringify(reader.paragraphs));
    eq('리더: 키워드로 문장 찾기(표본감사 부분)', reader.sentences[HK.findInSentences(reader.sentences, '표본감사 부분 읽어줘')].text, '표본감사는 모집단의 일부를 검사하는 절차이다.');
    eq('리더: 키워드로 문장 찾기(신뢰성)', reader.sentences[HK.findInSentences(reader.sentences, '신뢰성 읽어줘')].text, '감사증거의 신뢰성이 높을수록 필요한 양은 줄어든다.');
    eq('리더: 없는 키워드는 -1', HK.findInSentences(reader.sentences, '존재하지않는키워드'), -1);
    eq('리더: 긴 문장 강제 분할', HK.buildReader([{ page: 1, text: new Array(40).join('가나다라마바사아자차카타파하 ') }]).sentences.every(function (x) { return x.text.length <= 160; }), true);

    /* 7) 음성 명령 파서 */
    eq('음성명령: 3단원 읽어줘', HK.parseVoiceCommand('3단원 읽어줘'), { action: 'read-chapter', raw: '3단원 읽어줘', chapter: 3 });
    eq('음성명령: 제2장 보여줘', HK.parseVoiceCommand('제2장 보여줘').action, 'read-chapter');
    eq('음성명령: 제2장 번호', HK.parseVoiceCommand('제2장 보여줘').chapter, 2);
    eq('음성명령: 25페이지 읽어줘', HK.parseVoiceCommand('25페이지 읽어줘'), { action: 'read-page', raw: '25페이지 읽어줘', page: 25 });
    eq('음성명령: 이십오 페이지 읽어줘', HK.parseVoiceCommand('이십오 페이지 읽어줘').page, 25);
    eq('음성명령: 페이지 7쪽', HK.parseVoiceCommand('7쪽 읽어줘').page, 7);
    eq('음성명령: 표본감사 부분 읽어줘', HK.parseVoiceCommand('표본감사 부분 읽어줘'), { action: 'read-keyword', raw: '표본감사 부분 읽어줘', keyword: '표본감사' });
    eq('음성명령: 감사증거 읽어줘', HK.parseVoiceCommand('감사증거 읽어줘').keyword, '감사증거');
    eq('음성명령: 멈춰', HK.parseVoiceCommand('멈춰').action, 'pause');
    eq('음성명령: 다음 문단', HK.parseVoiceCommand('다음 문단').action, 'next');
    eq('음성명령: 이전 문단', HK.parseVoiceCommand('이전 문단').action, 'prev');
    eq('음성명령: 빠르게', HK.parseVoiceCommand('더 빠르게 읽어').action, 'faster');
    eq('음성명령: 천천히', HK.parseVoiceCommand('천천히').action, 'slower');
    eq('음성명령: 이상한 말은 unknown', HK.parseVoiceCommand('오늘 날씨 어때').action, 'unknown');
    eq('한국어 숫자: 이십오', HK.parseKoreanNumber('이십오'), 25);
    eq('한국어 숫자: 삼', HK.parseKoreanNumber('삼'), 3);
    eq('한국어 숫자: 십', HK.parseKoreanNumber('십'), 10);

    /* 8) 프롬프트 */
    var qm = HK.buildQuestionMessages('감사증거', '충분성은 양, 적합성은 질이다.', 'essay', { avoid: '이전문제' });
    ok('문제 프롬프트: 단원/원문/스키마 포함', qm[1].content.indexOf('감사증거') !== -1 && qm[1].content.indexOf('충분성은 양') !== -1 && qm[1].content.indexOf('answer_points') !== -1 && qm[1].content.indexOf('이전문제') !== -1);
    ok('문제 프롬프트: 유형별 지시(OX)', HK.buildQuestionMessages('t', 'x', 'ox')[1].content.indexOf('참/거짓') !== -1);
    var gm = HK.buildGradingMessages({ chapterTitle: '감사증거', type: 'essay', question: '충분성과 적합성을 설명하시오.', answer_points: ['양', '질'], context: '[1쪽] 충분성은 양이다.', answer: '양과 질입니다.' });
    ok('채점 프롬프트: 문제/답변/원문/규칙 포함', gm[1].content.indexOf('충분성과 적합성') !== -1 && gm[1].content.indexOf('양과 질입니다') !== -1 && gm[1].content.indexOf('missed_keywords') !== -1 && gm[1].content.indexOf('[1쪽]') !== -1);

    /* 9) 내장 샘플 + 토크나이즈 */
    var sample = HK.makeSampleDoc(t0);
    eq('샘플: 단원 2개', sample.chapters.length, 2);
    eq('샘플: 쪽수 4', sample.pageCount, 4);
    ok('샘플: 리더 문장 생성', HK.buildReader(sample.pages).sentences.length > 8);
    eq('토크나이즈: 조사 제거', HK.tokenize('표본감사는 절차를 검사하는'), ['표본감사는', '절차를', '검사하는']);
    ok('단원 텍스트 덧붙이기', HK.chapterText(sample, sample.chapters[0]).indexOf('감사의 목적') !== -1);

    /* 10) 스캔 PDF 감지 · OCR 범위 파싱 · 병합/이어하기 · 비용 추정 (v1.1.0) */
    var emptyPages = [1, 2, 3, 4, 5].map(function (n) { return { page: n, text: '' }; });
    var scanEmpty = HK.analyzeScanPages(emptyPages);
    ok('스캔감지: 텍스트 전부 빈 PDF → scanned', scanEmpty.scanned === true && scanEmpty.pageCount === 5 && scanEmpty.lowPages.length === 5, JSON.stringify(scanEmpty));
    eq('스캔감지: OCR 필요 쪽 = 전체', scanEmpty.needPages, [1, 2, 3, 4, 5]);

    var textPages = [1, 2, 3, 4].map(function (n) { return { page: n, text: '감사의 목적은 재무제표에 대한 의견을 표명하는 것이다. ' + n + '쪽 본문입니다.' }; });
    var scanText = HK.analyzeScanPages(textPages);
    ok('스캔감지: 글자 있는 PDF → scanned 아님', scanText.scanned === false && scanText.needPages.length === 0 && scanText.textPages === 4, JSON.stringify(scanText));

    var mixedMostlyScan = [
      { page: 1, text: '제1장 감사 목적\n' + new Array(12).join('가나다라마바사아자차카타파하 ') },
      { page: 2, text: '' }, { page: 3, text: '   ' }, { page: 4, text: '짧음' }
    ];
    var scanMix = HK.analyzeScanPages(mixedMostlyScan);
    ok('스캔감지: 3/4쪽이 20자 미만 → scanned', scanMix.scanned === true && scanMix.needPages.join(',') === '2,3,4' && scanMix.textPages === 1, JSON.stringify(scanMix));

    var halfScan = [
      { page: 1, text: '가나다라마바사아자차카타파하가나다라마바사아자차카타파하' },
      { page: 2, text: '' }, { page: 3, text: '가나다라마바사아자차카타파하가나다라마바사아자차카타파하' }, { page: 4, text: '' }
    ];
    ok('스캔감지: 딱 절반(2/4)은 스캔으로 보지 않음(단, OCR 필요 쪽은 남음)', HK.analyzeScanPages(halfScan).scanned === false && HK.analyzeScanPages(halfScan).needPages.join(',') === '2,4', JSON.stringify(HK.analyzeScanPages(halfScan)));
    ok('스캔감지: 1쪽짜리 빈 쪽은 scanned', HK.analyzeScanPages([{ page: 1, text: '' }]).scanned === true);
    ok('스캔감지: 19자(공백 뺌)는 미만, 20자는 아님', HK.analyzeScanPages([{ page: 1, text: '가나다라마바사아자차카타파하가나다라마' }]).needPages.length === 1 && HK.analyzeScanPages([{ page: 1, text: '가나다라마바사아자차카타파하가나다라마바' }]).needPages.length === 0, HK.analyzeScanPages([{ page: 1, text: '가나다라마바사아자차카타파하가나다라마' }]).needPages.length + ' / ' + HK.analyzeScanPages([{ page: 1, text: '가나다라마바사아자차카타파하가나다라마바' }]).needPages.length);

    var ocrDonePages = [
      { page: 1, text: '제1장 감사', ocr: true },
      { page: 2, text: '', ocr: true },
      { page: 3, text: '' },
      { page: 4, text: '' }
    ];
    var sum1 = HK.summarizeOcr(ocrDonePages);
    ok('OCR요약: 완료 2쪽(빈 쪽 포함) · 남은 2쪽', sum1.ocrDone === 2 && sum1.remaining === 2 && sum1.pageCount === 4, JSON.stringify(sum1));
    eq('스캔감지: ocr 완료 쪽은 needPages에서 제외', HK.analyzeScanPages(ocrDonePages).needPages, [3, 4]);

    eq('범위: 1-50 → 36쪽이면 1~36으로 클램프', HK.parsePageRangeInput('1-50', 36).pages.length, 36);
    eq('범위: 1-50 → 마지막 쪽 36', HK.parsePageRangeInput('1-50', 36).pages[35], 36);
    eq('범위: 31-36', HK.parsePageRangeInput('31-36', 36).pages, [31, 32, 33, 34, 35, 36]);
    eq('범위: 1,3,5-8 중복 제거 정렬', HK.parsePageRangeInput('1,3,5-8,5, 3', 36).pages, [1, 3, 5, 6, 7, 8]);
    eq('범위: ~ 물결표', HK.parsePageRangeInput('8~10', 36).pages, [8, 9, 10]);
    eq('범위: 거꾸로 쓴 8-3은 3~8', HK.parsePageRangeInput('8-3', 36).pages, [3, 4, 5, 6, 7, 8]);
    eq('범위: 전체', HK.parsePageRangeInput('전체', 5).pages, [1, 2, 3, 4, 5]);
    ok('범위: 빈 입력 오류', HK.parsePageRangeInput('', 36).ok === false && /입력/.test(HK.parsePageRangeInput('', 36).error));
    ok('범위: 글자 입력 오류', HK.parsePageRangeInput('abc', 36).ok === false);
    ok('범위: 범위 밖(50-60) 오류', HK.parsePageRangeInput('50-60', 36).ok === false && /1~36/.test(HK.parsePageRangeInput('50-60', 36).error));
    ok('범위: 범위 밖 단일 쪽(99) 오류', HK.parsePageRangeInput('99', 36).ok === false);
    eq('범위: 0-3은 1부터로 보정', HK.parsePageRangeInput('0-3', 36).pages, [1, 2, 3]);

    var fullScan36 = [];
    for (var sp = 1; sp <= 36; sp++) fullScan36.push({ page: sp, text: '' });
    eq('선택: 전체 → 36쪽', HK.selectOcrPages(fullScan36, { mode: 'all' }).pages.length, 36);
    eq('선택: 앞 30쪽만 먼저 → 1~30', HK.selectOcrPages(fullScan36, { mode: 'first30' }).pages.length, 30);
    eq('선택: 앞 30쪽 첫/끝 쪽', [HK.selectOcrPages(fullScan36, { mode: 'first30' }).pages[0], HK.selectOcrPages(fullScan36, { mode: 'first30' }).pages[29]], [1, 30]);
    eq('선택: 직접 입력 31-36', HK.selectOcrPages(fullScan36, { mode: 'custom', custom: '31-36' }).pages, [31, 32, 33, 34, 35, 36]);
    eq('선택: 직접 입력 1-50 → 36쪽 전체', HK.selectOcrPages(fullScan36, { mode: 'custom', custom: '1-50' }).pages.length, 36);
    ok('선택: 직접 입력 오류 전달', HK.selectOcrPages(fullScan36, { mode: 'custom', custom: 'abc' }).ok === false);

    // 이어하기: 1~30쪽은 이미 OCR 완료(ocr:true)인 상태에서 나머지
    var partial36 = fullScan36.map(function (p) { return p.page <= 30 ? { page: p.page, text: 'OCR 텍스트 ' + p.page, ocr: true } : p; });
    eq('이어하기: 전체 → 남은 31~36', HK.selectOcrPages(partial36, { mode: 'all' }).pages, [31, 32, 33, 34, 35, 36]);
    eq('이어하기: 앞 30쪽 → 남은 없음', HK.selectOcrPages(partial36, { mode: 'first30' }).pages, []);
    ok('이어하기: 이미 완료된 범위(1-30) 직접 입력 → 0쪽/오류', HK.selectOcrPages(partial36, { mode: 'custom', custom: '1-30' }).ok === false);

    // 텍스트 있는 쪽은 범위에 걸려도 OCR 대상에서 빠진다
    var mixed12 = [];
    for (var mp = 1; mp <= 6; mp++) mixed12.push({ page: mp, text: mp >= 3 ? '이미 글자가 있는 본문입니다. 아주 긴 문장으로 20자를 넘깁니다.' : '' });
    eq('선택: 글자 있는 쪽 제외하고 스캔 쪽만', HK.selectOcrPages(mixed12, { mode: 'all' }).pages, [1, 2]);
    eq('선택: 직접 입력 1-3 → 스캔 쪽 1,2만', HK.selectOcrPages(mixed12, { mode: 'custom', custom: '1-3' }).pages, [1, 2]);

    // 비전 OCR 메시지 구성
    var om = HK.buildOcrMessages(7, 'data:image/jpeg;base64,AAAA');
    ok('OCR 메시지: system + user 2개', om.length === 2 && om[0].role === 'system' && om[1].role === 'user');
    ok('OCR 메시지: 유저 content는 배열 [text, image_url]', Array.isArray(om[1].content) && om[1].content[0].type === 'text' && om[1].content[1].type === 'image_url');
    ok('OCR 메시지: 요청 문구 원문 포함', om[1].content[0].text.indexOf('이 교재 페이지의 모든 한글/영문/번호/표/기호를 빠짐없이 원문 그대로 옮겨 적어줘. 요약·해설 금지.') !== -1);
    ok('OCR 메시지: 쪽 번호 + 이미지 URL + detail high', om[1].content[0].text.indexOf('[7쪽]') === 0 && om[1].content[1].image_url.url === 'data:image/jpeg;base64,AAAA' && om[1].content[1].image_url.detail === 'high');

    // OCR 응답 정리
    eq('OCR 텍스트: 코드펜스 제거', HK.normalizeOcrText('```text\n제1장 감사 목적\n본문입니다.\n```'), '제1장 감사 목적\n본문입니다.');
    eq('OCR 텍스트: 안내문 첫 줄 제거', HK.normalizeOcrText('다음은 이 페이지의 원문입니다:\n제1장 감사 목적\n본문입니다.'), '제1장 감사 목적\n본문입니다.');
    eq('OCR 텍스트: 실제 본문 첫 줄은 유지', HK.normalizeOcrText('제1장 감사 목적\n본문입니다.'), '제1장 감사 목적\n본문입니다.');
    eq('OCR 텍스트: 빈 응답 → 빈 문자열', HK.normalizeOcrText('   \n  '), '');

    // 렌더 크기 (긴 변 최대 1800px)
    var rtA4 = HK.computeRenderTarget(595, 842);
    ok('렌더크기: A4(595×842) → 긴 변 1800px', rtA4.height === 1800 && rtA4.width === 1272 && rtA4.width <= 1800, JSON.stringify(rtA4));
    var rtBig = HK.computeRenderTarget(3000, 4000);
    ok('렌더크기: 큰 원본(3000×4000) → 1350×1800', rtBig.width === 1350 && rtBig.height === 1800, JSON.stringify(rtBig));
    var rtSmall = HK.computeRenderTarget(100, 140);
    ok('렌더크기: 작은 쪽은 4배 키움(최대 4배)', rtSmall.width === 400 && rtSmall.height === 560, JSON.stringify(rtSmall));
    ok('렌더크기: 항상 긴 변 ≤ 1800', [[595, 842], [842, 595], [2000, 2000], [5000, 100], [10, 10]].every(function (wh) { var r = HK.computeRenderTarget(wh[0], wh[1]); return Math.max(r.width, r.height) <= 1800; }));

    // 비용 추정 (APIMaster 실측 단가)
    var estLuna30 = HK.estimateOcrCost(30, 'vision', 'gpt-6-luna');
    near('비용: luna 30쪽 ≈ $0.0079', estLuna30.usd, 0.00793, 0.0003);
    var estSol30 = HK.estimateOcrCost(30, 'vision', 'gpt-6.2-sol');
    near('비용: sol 30쪽 ≈ $0.0303', estSol30.usd, 0.03026, 0.001);
    ok('비용: sol이 luna보다 비쌈(약 3.8배)', estSol30.usd > estLuna30.usd * 3.5 && estSol30.usd < estLuna30.usd * 4.2, estSol30.usd + ' vs ' + estLuna30.usd);
    ok('비용: 페이지 수에 비례', Math.abs(HK.estimateOcrCost(60, 'vision', 'gpt-6-luna').usd - estLuna30.usd * 2) < 1e-9);
    eq('비용: 0쪽 → $0', HK.estimateOcrCost(0, 'vision', 'gpt-6-luna').usd, 0);
    var estTess = HK.estimateOcrCost(30, 'tesseract', 'gpt-6-luna');
    ok('비용: Tesseract는 무료(usd 0)', estTess.usd === 0 && estTess.engine === 'tesseract', JSON.stringify(estTess));
    ok('시간: 30쪽 luna 예상 1.5분 · sol 2.3분', Math.abs(estLuna30.minutes - 1.5) < 1e-9 && Math.abs(estSol30.minutes - 2.3) < 1e-9, estLuna30.minutes + ' / ' + estSol30.minutes);
    ok('시간: Tesseract 30쪽 2.5분', Math.abs(estTess.minutes - 2.5) < 1e-9, String(estTess.minutes));
    ok('비용: 알 수 없는 모델은 sol 단가로 폴백', HK.estimateOcrCost(30, 'vision', 'weird-model').usd === estSol30.usd);
    ok('실비용: usage 토큰으로 계산(luna 1쪽)', Math.abs(HK.ocrUsageCost(1400, 1600, 'gpt-6-luna') - estLuna30.usd / 30) < 1e-9);
    eq('실비용: 토큰 0이면 0', HK.ocrUsageCost(0, 0, 'gpt-6-luna'), 0);

    // OCR 결과 페이지 반영 · 캐시 병합
    var pgBase = [{ page: 1, text: '' }, { page: 2, text: '원래 글자 있는 쪽입니다. 충분히 긴 원문 텍스트 20자 넘음.' }, { page: 3, text: '' }];
    var afterApply = HK.applyOcrPage(pgBase, 1, '  제1장 감사 목적\n\n\n본문  ', { engine: 'vision', model: 'gpt-6-luna', at: 123 });
    ok('OCR 반영: 1쪽 텍스트 + ocr:true + 메타', afterApply[0].text === '제1장 감사 목적\n\n본문' && afterApply[0].ocr === true && afterApply[0].ocrEngine === 'vision' && afterApply[0].ocrModel === 'gpt-6-luna' && afterApply[0].ocrAt === 123, JSON.stringify(afterApply[0]));
    ok('OCR 반영: 다른 쪽은 그대로', afterApply[1].text === pgBase[1].text && afterApply[2].text === '' && afterApply[2].ocr === undefined);
    ok('OCR 반영: 원본 배열 불변', pgBase[0].text === '' && pgBase[0].ocr === undefined);
    var afterBlank = HK.applyOcrPage(pgBase, 3, '', { engine: 'vision', model: 'gpt-6-luna' });
    ok('OCR 반영: 빈 쪽 결과도 ocr 완료 표시', afterBlank[2].ocr === true && afterBlank[2].text === '');

    var cacheRecs = [
      { page: 1, text: '캐시에서 복구한 1쪽 텍스트입니다.', engine: 'vision', model: 'gpt-6-luna', at: 1000 },
      { page: 2, text: '캐시의 짧은 글자', engine: 'vision', model: 'gpt-6-luna', at: 1000 },
      { page: 3, text: '', engine: 'vision', model: 'gpt-6-luna', at: 1000 }
    ];
    var merged = HK.mergeOcrCache(pgBase, cacheRecs);
    ok('캐시병합: 빈 1쪽에 캐시 텍스트 적용 + ocr:true', merged[0].text === '캐시에서 복구한 1쪽 텍스트입니다.' && merged[0].ocr === true && merged[0].ocrEngine === 'vision');
    ok('캐시병합: 이미 글자 있는 2쪽은 덮어쓰지 않음', merged[1].text === pgBase[1].text && merged[1].ocr === undefined);
    ok('캐시병합: 빈 쪽 캐시(빈 문자열)도 ocr 완료로 표시', merged[2].ocr === true && merged[2].text === '');
    var mergedAgain = HK.mergeOcrCache(merged, cacheRecs);
    eq('캐시병합: 두 번 해도 동일(멱등)', mergedAgain.map(function (p) { return [p.text, !!p.ocr]; }), merged.map(function (p) { return [p.text, !!p.ocr]; }));
    ok('캐시병합: 기록이 없으면 그대로', HK.mergeOcrCache(pgBase, []).every(function (p, i) { return p.text === pgBase[i].text; }));

    return { passed: passed, failed: failed, results: results };
  }

  if (typeof window !== 'undefined') window.runCoreTests = runCoreTests;
  if (typeof module !== 'undefined' && module.exports) module.exports = runCoreTests;
})(typeof globalThis !== 'undefined' ? globalThis : this);
