# 🎧 하끝 구술 퀴즈 (`hakkeut-voice`) v1.1.0

하끝 PDF를 브라우저 안에서 읽어 단원별 **구술 퀴즈 · 음성 문답 · 원문 대조 엄격 채점 · 읽어주기(리더) · 망각곡선 복습**까지 해 주는 독립 PWA. **v1.1.0은 글자가 없는 스캔 이미지 PDF를 자동 감지해 OCR로 텍스트를 뽑아 줍니다.**

- 라이브: https://gukiya123-ship-it.github.io/hakkeut-voice/
- 단위 테스트: https://gukiya123-ship-it.github.io/hakkeut-voice/tests.html
- AI: APIMaster `https://apimaster.ai/v1` (기본 채점 `gpt-6.2-sol`, O/X·단축 `gpt-6-luna`, OCR 기본 `gpt-6-luna`·선택 `gpt-6.2-sol`). API 키는 설정 화면에서 1회 입력 → 기기 `localStorage`에만 저장하며 저장소에는 없다.

## 기능

1. **PDF 로컬 업로드 · 단원 자동 인식**
   - pdf.js(CDN)로 브라우저 안에서만 텍스트 추출. PDF 원본은 외부로 전송하지 않고 기기 `IndexedDB`(`pdfs`)에 보관. 추출한 텍스트·단원은 `IndexedDB`(`docs`)에 저장.
   - PDF 북마크(목차) 우선, 없으면 `제N장 / N단원 / Chapter N / 01. 제목` 패턴으로 자동 분할. 제목 수정·합치기·나누기·재감지 가능.
   - 여러 PDF 저장·전환. 직접 작성한 감사 기초 샘플 자료 1개(2단원·4쪽) 내장.
2. **🆕 스캔 PDF 자동 감지 → OCR 안내 시트 (v1.1.0)**
   - pdf.js 텍스트 추출 결과가 비어 있거나 절반을 넘는 쪽이 20자 미만이면 에러로 끝내지 않고 **`스캔 PDF 감지 (총 N쪽)`** 시트를 띄워 원탭으로 OCR을 시작.
   - **범위 선택**: `전체` / `앞 30쪽만 먼저` / `직접 입력 (예: 1-50, 31-40, 1,3,5-8)`.
   - **영구 캐시 · 이어하기**: 추출한 쪽은 쪽별로 `IndexedDB`(`ocr`)에 저장하고 문서 페이지에도 반영. 중간에 일시정지·닫기·새로고침해도 이미 뽑은 쪽은 건너뛰고 남은 쪽만 `이어서 OCR`. 완료된 앞쪽부터 바로 단원 인식·퀴즈·읽기 사용 가능.
   - **엔진 1 — AI 비전 OCR (기본·권장, 정확·빠름)**: pdf.js로 페이지를 Canvas(긴 변 최대 `1800px`, 대비 1.18·언샤프 선명도 보정, JPEG `0.85`)로 렌더링 → APIMaster 연결 키 재사용 → `gpt-6-luna`(기본) 또는 `gpt-6.2-sol` 비전 호출. 프롬프트: “이 교재 페이지의 모든 한글/영문/번호/표/기호를 빠짐없이 원문 그대로 옮겨 적어줘. 요약·해설 금지.” **동시성 3 병렬 · 실패 쪽 자동 재시도 1회 · 진행률 바(`N / M쪽 · 예상 비용`) · 일시정지/이어하기 · 실패 쪽 다시 시도**.
   - **엔진 2 — Tesseract.js (`kor+eng`, 무료·API 키 불필요)**: API 키가 없으면 자동 선택. 기기에서 직접 인식하며 첫 실행 때 언어 데이터(~15MB)를 내려받는다. 무료 대안으로 선택 가능.
   - **비용 추정**: APIMaster 실측 단가(`gpt-6-luna #275 $0.028/$0.1407`, `gpt-6.2-sol #392 $0.1073/$0.5366` per 1M tokens)와 쪽당 토큰 추정(입력 1,400 · 출력 1,600)으로 예상 비용·시간을 표시하고, 응답 `usage`가 오면 누적 실비용으로 계산.
3. **단원별 출제 (`글 + 음성`)**
   - 유형: `서술·구술형`(기본) / `O/X·단답` / `혼합`.
   - 문제를 음성으로 읽고(Web Speech TTS 기본, OpenAI `/audio/speech` 선택), 자동으로 마이크를 켜 답변을 받아 자동 채점(핸즈프리). 타이핑·Whisper STT도 가능.
4. **엄격 채점 · 보완 피드백**
   - 채점 JSON: 점수(0~100)·판정(맞음/부분맞음/다시)·맞춘 키워드·빠진 필수 키워드·하끝 원문 근거(쪽·발췌)·모범 답변·총평.
   - `다시 말해보기` 원탭 재응답·재채점, 모범 답변 읽어주기.
5. **망각곡선 복습 (간이 FSRS)**
   - `완벽` 1→3→7→14→30일, `애매` 같은 단계 유지, `다시` 10분 뒤 · 0단계. 점수로 자동 평가(≥85 완벽, 60~84 애매, <60 다시) + 수동 자기평가 덮어쓰기.
   - 오늘 복습 배지·목록, 단원별 진도율·평균 점수·약점 키워드.
6. **읽어주기(리더) 모드**
   - 단원/페이지/키워드 검색으로 찾아 읽기, 마이크로 `"3단원 읽어줘"` `"25페이지 읽어줘"` `"표본감사 부분 읽어줘"` `"다음 문단"` `"멈춰"` `"더 빠르게"` 등 음성 명령.
   - 재생/일시정지, 이전·다음 문단, 속도 0.8×~2.0×, 문단 반복, 현재 문장 하이라이트·자동 스크롤.
   - MediaSession(지원 브라우저) 잠금화면·알림바 재생/정지/다음/이전.
7. **PWA**
   - 상대경로 `manifest.webmanifest`(`id: /hakkeut-voice/`), 아이콘 180/192/512, `sw.js` 캐시 `hakkeut-voice-v1.1.0`, 업데이트 배너·새로고침.
   - 파스텔 라이트 / 다크 / 기기 설정, 글씨 크기 3단계, 모바일 퍼스트 풀폭.

## 파일

- `index.html` · `styles.css` · `app.js` · `core.js`(순수 로직: 단원 분할·채점 파싱·FSRS·음성명령 + 스캔 감지·범위 파싱·OCR 병합/이어하기·비용 추정) · `sw.js` · `manifest.webmanifest`
- `tests/core.test.js` · `tests/run_tests.py`(quickjs, 142개) · `tests.html`(브라우저 테스트)
- `tests/ocr_e2e/` — 실제 이미지 기반 36쪽 스캔 PDF(`scan_hakkeut_36p.pdf`) + mock 비전 OCR E2E (`e2e_ocr.py`, `gen_scan_pdf.py`, `fixture.json`)

## 테스트

```bash
python3 tests/run_tests.py                 # core.js 단위 테스트 (quickjs, 142개)
python3 tests/ocr_e2e/e2e_ocr.py           # 스캔 PDF OCR E2E (Playwright, 87개 검사 · mock 비전 OCR + Tesseract 스텁)
```

> `e2e_ocr.py`는 로컬 정적 서버(`127.0.0.1:8192`)를 띄우고 `https://apimaster.ai/v1/**`를 mock으로 가로챕니다. 실제 API 키·과금 없음. 스크린샷은 `OCR_SHOT_DIR`(기본 `tests/ocr_e2e/shots`)에 저장.

## IndexedDB 저장소 (`hakkeut-voice`, v2)

- `docs` — 자료(페이지 텍스트·단원·OCR 플래그·`scan`·`chaptersAuto`·`pdfStored`)
- `review` — 복습(FSRS) 기록
- `pdfs` — 업로드한 PDF 원본(Blob). 나중에 이어서 OCR할 때 재렌더링용
- `ocr` — 쪽별 OCR 결과 영구 캐시(`key = docId#page`, index `docId`). 앱 시작 시 `docs.pages`로 자동 복구

## 실기기 음성 참고

- **Android Chrome**: Web Speech TTS·STT 모두 동작. 첫 사용 때 마이크 권한 허용 필요. 화면을 끄면 TTS/리더가 멈출 수 있음. 스캔 PDF OCR은 화면을 켜 둔 채 쓰길 권장(백그라운드 탭에서 브라우저가 타이머를 늦출 수 있음).
- **iPhone Safari**: TTS는 대체로 동작하나 Web Speech STT 지원이 불안정 → 설정에서 Whisper로 전환하거나 타이핑. 무음 모드에서는 소리가 나지 않을 수 있음.
- **PC Chrome/Edge**: Web Speech TTS·STT, MediaSession 모두 지원.
- Web Speech 엔진은 기기·브라우저의 음성 팩에 따라 목소리가 달라지고, SpeechRecognition은 Chrome 계열에서만 안정적이다.
