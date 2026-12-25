# 🎧 하끝 구술 퀴즈 (`hakkeut-voice`) v1.0.0

하끝 PDF를 브라우저 안에서 읽어 단원별 **구술 퀴즈 · 음성 문답 · 원문 대조 엄격 채점 · 읽어주기(리더) · 망각곡선 복습**까지 해 주는 독립 PWA.

- 라이브: https://gukiya123-ship-it.github.io/hakkeut-voice/
- 단위 테스트: https://gukiya123-ship-it.github.io/hakkeut-voice/tests.html
- AI: APIMaster `https://apimaster.ai/v1` (기본 `gpt-6.2-sol`, O/X·단답 `gpt-6-luna`). API 키는 설정 화면에서 1회 입력 → 기기 `localStorage`에만 저장하며 저장소에는 없다.

## 기능

1. **PDF 로컬 업로드 · 단원 자동 인식**
   - pdf.js(CDN)로 브라우저 안에서만 텍스트 추출, PDF 원본은 외부로 전송하지 않음. 추출한 텍스트·단원은 `IndexedDB`(`hakkeut-voice`)에 저장.
   - PDF 북마크(목차) 우선, 없으면 `제N장 / N단원 / Chapter N / 01. 제목` 패턴으로 자동 분할. 제목 수정·합치기·나누기·재감지 가능.
   - 여러 PDF 저장·전환. 직접 작성한 감사 기초 샘플 자료 1개(2단원·4쪽) 내장.
2. **단원별 출제 (`글 + 음성`)**
   - 유형: `서술·구술형`(기본) / `O/X·단답` / `혼합`.
   - 문제를 음성으로 읽고(Web Speech TTS 기본, OpenAI `/audio/speech` 선택), 자동으로 마이크를 켜 답변을 받아 자동 채점(핸즈프리). 타이핑·Whisper STT도 가능.
3. **엄격 채점 · 보완 피드백**
   - 채점 JSON: 점수(0~100)·판정(맞음/부분맞음/다시)·맞춘 키워드·빠진 필수 키워드·하끝 원문 근거(쪽·발췌)·모범 답변·총평.
   - `다시 말해보기` 원탭 재응답·재채점, 모범 답변 읽어주기.
4. **망각곡선 복습 (간이 FSRS)**
   - `완벽` 1→3→7→14→30일, `애매` 같은 단계 유지, `다시` 10분 뒤 · 0단계. 점수로 자동 평가(≥85 완벽, 60~84 애매, <60 다시) + 수동 자기평가 덮어쓰기.
   - 오늘 복습 배지·목록, 단원별 진도율·평균 점수·약점 키워드.
5. **읽어주기(리더) 모드**
   - 단원/페이지/키워드 검색으로 찾아 읽기, 마이크로 `"3단원 읽어줘"` `"25페이지 읽어줘"` `"표본감사 부분 읽어줘"` `"다음 문단"` `"멈춰"` `"더 빠르게"` 등 음성 명령.
   - 재생/일시정지, 이전·다음 문단, 속도 0.8×~2.0×, 문단 반복, 현재 문장 하이라이트·자동 스크롤.
   - MediaSession(지원 브라우저) 잠금화면·알림바 재생/정지/다음/이전.
6. **PWA**
   - 상대경로 `manifest.webmanifest`(`id: /hakkeut-voice/`), 아이콘 180/192/512, `sw.js` 캐시 `hakkeut-voice-v1.0.0`, 업데이트 배너·새로고침.
   - 파스텔 라이트 / 다크 / 기기 설정, 글씨 크기 3단계, 모바일 퍼스트 풀폭.

## 파일

- `index.html` · `styles.css` · `app.js` · `core.js`(순수 로직) · `sw.js` · `manifest.webmanifest`
- `tests/core.test.js` · `tests/run_tests.py`(quickjs) · `tests.html`(브라우저 테스트)
- `README.md`

## 단위 테스트

```bash
python3 tests/run_tests.py     # core.js 단위 테스트 (quickjs, 78개)
```

## 실기기 음성 참고

- **Android Chrome**: Web Speech TTS·STT 모두 동작. 첫 사용 때 마이크 권한 허용 필요. 화면을 끄면 TTS/리더가 멈출 수 있음.
- **iPhone Safari**: TTS는 대체로 동작하나 Web Speech STT 지원이 불안정 → 설정에서 Whisper로 전환하거나 타이핑. 무음 모드에서는 소리가 나지 않을 수 있음.
- **PC Chrome/Edge**: Web Speech TTS·STT, MediaSession 모두 지원.
- Web Speech 엔진은 기기·브라우저의 음성 팩에 따라 목소리가 달라지고, SpeechRecognition은 Chrome 계열에서만 안정적이다.
