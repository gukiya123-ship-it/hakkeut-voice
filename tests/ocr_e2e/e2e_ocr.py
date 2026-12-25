#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""하끝 구술 퀴즈 v1.1.0 — 스캔 PDF 자동 OCR E2E 테스트 + 390px 스크린샷
- 36쪽 스캔 이미지 PDF 업로드 → 스캔 감지 시트 → 범위 선택(전체/앞30/직접입력)
- mock AI 비전 OCR: 동시성 3, 실패 재시도 1회, 일시정지/이어하기, 실패 쪽 재시도
- IndexedDB OCR 캐시 영구 저장 · 앞쪽 완료분부터 단원/읽기 즉시 사용
- Tesseract.js(무료) 경로는 window.Tesseract 스텁으로 통합 검증
"""
import asyncio, base64, functools, io, json, os, re, sys, threading, time
from http.server import HTTPServer, SimpleHTTPRequestHandler
from playwright.async_api import async_playwright
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..', '..'))
OUT = os.environ.get('OCR_SHOT_DIR', os.path.join(HERE, 'shots'))
PORT = int(os.environ.get('OCR_E2E_PORT', '8192'))
BASE = f'http://127.0.0.1:{PORT}/'
SCAN_PDF = os.path.join(HERE, 'scan_hakkeut_36p.pdf')
FIXTURE = json.load(open(os.path.join(HERE, 'fixture.json'), encoding='utf-8'))
os.makedirs(OUT, exist_ok=True)

PROMPT = '이 교재 페이지의 모든 한글/영문/번호/표/기호를 빠짐없이 원문 그대로 옮겨 적어줘. 요약·해설 금지.'


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


def serve():
    httpd = HTTPServer(('127.0.0.1', PORT), functools.partial(Quiet, directory=ROOT))
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd


FAKE_TTS = r"""
(() => {
  window.__spoken = [];
  const synth = {
    speaking: false, paused: false,
    getVoices(){ return [{name:'테스트 한국어', lang:'ko-KR', voiceURI:'test-ko'}]; },
    cancel(){ this._timer && clearTimeout(this._timer); this._timer = null; },
    speak(u){ this._cur = u; window.__spoken.push(u.text); this.speaking = true; this.paused = false;
      this._timer = setTimeout(() => { this.speaking = false; if (u.onend) u.onend(); }, 120); },
    pause(){ this.paused = true; if (this._timer) { clearTimeout(this._timer); this._timer = null; } },
    resume(){ if (this._cur && !this._timer) { this.paused = false; const u = this._cur;
      this._timer = setTimeout(() => { this.speaking = false; if (u.onend) u.onend(); }, 120); } }
  };
  Object.defineProperty(window, 'speechSynthesis', { value: synth, configurable: true });
  window.SpeechSynthesisUtterance = function (t) { this.text = t; this.lang=''; this.rate=1; this.pitch=1; this.volume=1; };
})();
"""

TESS_STUB = r"""
(() => {
  window.__tessCalls = [];
  window.Tesseract = {
    createWorker: async function (lang, oem, opts) {
      window.__tessCalls.push({ kind: 'create', lang: lang, oem: oem });
      return {
        recognize: async function (canvas) {
          window.__tessCalls.push({ kind: 'recognize', w: canvas.width, h: canvas.height });
          return { data: { text: '제2장 감사증거\n\nTesseract 가짜 인식 결과: 충분성은 감사증거의 양이고 적합성은 질이다.\n[원문 2쪽]' } };
        },
        terminate: async function () { window.__tessCalls.push({ kind: 'terminate' }); }
      };
    }
  };
})();
"""

checks = []


def check(name, cond, detail=''):
    checks.append((name, bool(cond), str(detail)))


def main():
    httpd = serve()

    mock = {
        'delay': 0.22, 'cur': 0, 'max_cur': 0, 'attempts': {}, 'page9_fail': True,
        'calls': 0, 'images': [], 'prompt_ok': [], 'models': [], 'errors': [],
    }

    async def api_handler(route):
        req = route.request
        if req.method == 'OPTIONS':
            await route.fulfill(status=204, headers={
                'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*',
                'Access-Control-Allow-Methods': 'POST, GET, OPTIONS'})
            return
        body = json.loads(req.post_data or '{}')
        msgs = body.get('messages', [])
        user = msgs[-1]['content'] if msgs else ''
        text = ''
        data_url = ''
        detail = ''
        if isinstance(user, list):
            for part in user:
                if part.get('type') == 'text':
                    text = part.get('text', '')
                elif part.get('type') == 'image_url':
                    data_url = part['image_url'].get('url', '')
                    detail = part['image_url'].get('detail', '')
        m = re.search(r'\[(\d+)쪽\]', text)
        page_no = int(m.group(1)) if m else 0
        mock['calls'] += 1
        mock['attempts'][page_no] = mock['attempts'].get(page_no, 0) + 1
        att = mock['attempts'][page_no]
        mock['models'].append(body.get('model'))
        mock['cur'] += 1
        mock['max_cur'] = max(mock['max_cur'], mock['cur'])
        if page_no == 1 and att == 1:
            try:
                assert data_url.startswith('data:image/jpeg;base64,'), data_url[:40]
                raw = base64.b64decode(data_url.split(',', 1)[1])
                img = Image.open(io.BytesIO(raw))
                g = img.convert('L')
                hist = g.histogram()
                total = sum(hist)
                mean = sum(i * h for i, h in enumerate(hist)) / total
                dark = sum(hist[:128]) / total
                mock['images'].append({'format': img.format, 'size': img.size, 'bytes': len(raw), 'mean': round(mean, 1), 'dark': round(dark, 4)})
                mock['prompt_ok'].append({
                    'text': text, 'detail': detail, 'model': body.get('model'),
                    'temperature': body.get('temperature'), 'max_tokens': body.get('max_tokens'),
                    'sys': msgs[0].get('content', ''), 'roles': [x.get('role') for x in msgs],
                })
            except Exception as e:  # noqa
                mock['errors'].append('image:' + repr(e))
        await asyncio.sleep(mock['delay'])
        mock['cur'] -= 1
        fail = (page_no == 5 and att == 1) or (page_no == 9 and mock['page9_fail'])
        headers = {'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*'}
        if fail:
            await route.fulfill(status=500, content_type='application/json', headers=headers,
                                body=json.dumps({'error': {'message': 'mock upstream 500'}}))
            return
        content = FIXTURE[str(page_no)] if str(page_no) in FIXTURE else ''
        if page_no == 3:
            content = '```text\n' + content + '\n```'   # 코드펜스 제거 검증
        await route.fulfill(status=200, content_type='application/json', headers=headers, body=json.dumps({
            'id': 'cmpl-ocr', 'object': 'chat.completion',
            'choices': [{'index': 0, 'message': {'role': 'assistant', 'content': content}, 'finish_reason': 'stop'}],
            'usage': {'prompt_tokens': 1400, 'completion_tokens': 1600, 'total_tokens': 3000},
        }))

    async def run():
        async with async_playwright() as p:
            b = await p.chromium.launch()
            ctx = await b.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, locale='ko-KR')
            page = await ctx.new_page()
            await page.add_init_script(FAKE_TTS)
            errors = []
            page.on('pageerror', lambda e: errors.append('pageerror:' + str(e)))
            page.on('console', lambda m: errors.append('console:' + m.text) if m.type == 'error' else None)

            await page.goto(BASE)
            await page.wait_for_function('window.__hkReady === true', timeout=15000)
            check('로드: 앱 준비 완료', True)
            check('로드: 버전 표시 v1.1.0', 'v1.1.0' in await page.inner_text('.brand .ver'), await page.inner_text('.brand .ver'))
            await page.evaluate("""() => { localStorage.setItem('hk.settings.v1', JSON.stringify(
                {apiKey:'sk-test-key', autoRead:false, autoListen:false, autoSend:true, theme:'light', ocrModel:'gpt-6-luna'})); }""")
            await page.reload()
            await page.wait_for_function('window.__hkReady === true', timeout=15000)
            await page.route('https://apimaster.ai/v1/**', api_handler)

            # ---------- 1) 스캔 PDF 업로드 → 스캔 감지 시트 ----------
            await page.click('.nav-btn[data-tab="docs"]')
            await page.wait_for_selector('#tab-docs.active')
            await page.set_input_files('#pdfInput', SCAN_PDF)
            await page.wait_for_selector('#ocrSheetBackdrop:not([hidden])', timeout=30000)
            await page.wait_for_timeout(350)

            st = await page.inner_text('#uploadStatus')
            check('업로드: 에러 대신 스캔 PDF 감지 안내', '스캔 PDF 감지' in st and '❌' not in st and '텍스트를 뽑지 못했어요' not in st, st[:100])
            check('시트 제목: 스캔 PDF 감지 (총 36쪽)', await page.inner_text('#ocrSheetTitle') == '스캔 PDF 감지 (총 36쪽)', await page.inner_text('#ocrSheetTitle'))
            sub = await page.inner_text('#ocrSheetSub')
            check('시트 부제: OCR 필요 36쪽 · 완료 0쪽', 'OCR 필요 36쪽' in sub and '완료 0쪽' in sub, sub)
            check('통계: 총 36쪽 / OCR 필요 36 / 완료 0', (
                await page.inner_text('#ocrTotalPages') == '36' and await page.inner_text('#ocrNeedPages') == '36'
                and await page.inner_text('#ocrDonePages') == '0'))
            chips_txt = await page.eval_on_selector_all('#ocrRangeChips .chip', 'els => els.map(e => e.textContent.trim())')
            check('범위 칩: 전체(36쪽) / 앞 30쪽만 먼저 / 직접 입력', chips_txt == ['전체 (36쪽)', '앞 30쪽만 먼저', '직접 입력'], chips_txt)
            check('기본 엔진: AI 비전 OCR 선택', await page.evaluate("document.querySelector('input[name=\"ocrEngine\"]:checked').value") == 'vision')
            check('기본 모델: gpt-6-luna', await page.input_value('#ocrModelSelect') == 'gpt-6-luna', await page.input_value('#ocrModelSelect'))
            check('기본 선택 쪽: 36쪽', await page.inner_text('#ocrSelCount') == '36쪽', await page.inner_text('#ocrSelCount'))
            est_cost_36 = await page.inner_text('#ocrEstCost')
            est_time_36 = await page.inner_text('#ocrEstTime')
            check('예상 비용: 전체 36쪽 luna ≈ $0.0095 표시', '$0.0095' in est_cost_36 and '쪽당' in est_cost_36, est_cost_36)
            check('예상 시간: 전체 36쪽 약 2분', '분' in est_time_36, est_time_36)
            doc_id = await page.evaluate("HKApp.state.docs.find(d => !d.sample).id")
            scan_doc = await page.evaluate("(() => { const d = HKApp.state.docs.find(x => !x.sample); return {scan:d.scan, pdfStored:d.pdfStored, pageCount:d.pageCount, chapters:d.chapters.length}; })()")
            check('자료 저장: scan=true · pdfStored=true · 36쪽', scan_doc['scan'] is True and scan_doc['pdfStored'] is True and scan_doc['pageCount'] == 36, scan_doc)

            # 전체 시트 스크린샷 (390px 폭, 시트 전체가 보이게 높이만 늘림)
            await page.set_viewport_size({'width': 390, 'height': 1220})
            await page.wait_for_timeout(250)
            await page.screenshot(path=f'{OUT}/hakkeut-voice-v1.1.0-ocr-sheet.png')
            # 다크 모드 시트
            await page.evaluate("document.documentElement.setAttribute('data-theme','dark')")
            await page.wait_for_timeout(200)
            await page.screenshot(path=f'{OUT}/hakkeut-voice-v1.1.0-ocr-sheet-dark.png')
            await page.evaluate("document.documentElement.setAttribute('data-theme','light')")
            await page.set_viewport_size({'width': 390, 'height': 844})
            await page.wait_for_timeout(150)

            # ---------- 2) 직접 입력 범위 검증 ----------
            await page.click('#ocrRangeChips .chip[data-range="custom"]')
            check('직접 입력: 입력칸 표시', await page.is_visible('#ocrCustomRange'))
            await page.fill('#ocrCustomRange', 'abc')
            await page.wait_for_timeout(80)
            err_txt = await page.inner_text('#ocrRangeError')
            check('직접 입력: "abc" → 형식 오류 + 시작 비활성', '형식' in err_txt and await page.is_disabled('#btnOcrStart'), err_txt)
            await page.fill('#ocrCustomRange', '50-60')
            await page.wait_for_timeout(80)
            err_txt = await page.inner_text('#ocrRangeError')
            check('직접 입력: 50-60 → 1~36쪽 범위 오류', '1~36' in err_txt and await page.is_disabled('#btnOcrStart'), err_txt)
            await page.fill('#ocrCustomRange', '31-36')
            await page.wait_for_timeout(80)
            check('직접 입력: 31-36 → 6쪽 선택', await page.inner_text('#ocrSelCount') == '6쪽', await page.inner_text('#ocrSelCount'))
            check('직접 입력: 31-36 예상 비용 $0.0016', '$0.0016' in await page.inner_text('#ocrEstCost'), await page.inner_text('#ocrEstCost'))
            check('직접 입력: 31-36 예상 시간 1분 미만', '1분 미만' in await page.inner_text('#ocrEstTime'), await page.inner_text('#ocrEstTime'))
            check('직접 입력: 오류 사라짐 · 시작 버튼 활성', await page.is_hidden('#ocrRangeError') and not await page.is_disabled('#btnOcrStart'))
            start_txt = await page.inner_text('#btnOcrStart')
            check('시작 버튼: 선택한 6쪽 표시', '선택한 6쪽' in start_txt, start_txt)
            await page.screenshot(path=f'{OUT}/hakkeut-voice-v1.1.0-ocr-custom.png')

            # "앞 30쪽만 먼저"
            await page.click('#ocrRangeChips .chip[data-range="first30"]')
            await page.wait_for_timeout(100)
            check('앞 30쪽만 먼저 → 30쪽 선택', await page.inner_text('#ocrSelCount') == '30쪽', await page.inner_text('#ocrSelCount'))
            check('앞 30쪽: 직접 입력칸 숨김', await page.is_hidden('#ocrCustomRange'))
            start_txt = await page.inner_text('#btnOcrStart')
            check('시작 버튼: 선택한 30쪽', '선택한 30쪽' in start_txt, start_txt)

            # ---------- 3) OCR 시작 → 진행률 → 일시정지 ----------
            await page.click('#btnOcrStart')
            await page.wait_for_selector('#ocrProgress:not([hidden])', timeout=5000)
            await page.wait_for_function('window.HKApp.state.ocr.job && HKApp.state.ocr.job.done >= 4', timeout=20000, polling=40)
            prog_count = await page.inner_text('#ocrProgCount')
            prog_cost = await page.inner_text('#ocrProgCost')
            prog_meta = await page.inner_text('#ocrProgMeta')
            check('진행률: "N / 30쪽" 표시', re.match(r'^\d+ / 30쪽$', prog_count) is not None, prog_count)
            check('진행률: 예상 비용 표시', '예상 비용 $' in prog_cost and '총 $0.0079' in prog_cost, prog_cost)
            check('진행률: 메타 AI 비전 OCR · gpt-6-luna · 앞 30쪽', 'AI 비전 OCR · gpt-6-luna' in prog_meta and '앞 30쪽' in prog_meta, prog_meta)
            bar_w = await page.evaluate("document.querySelector('#ocrProgBar').style.width")
            check('진행률 바: 0% 초과', bar_w.endswith('%') and float(bar_w[:-1]) > 0, bar_w)
            await page.screenshot(path=f'{OUT}/hakkeut-voice-v1.1.0-ocr-progress.png')

            await page.click('#btnOcrPause')
            await page.wait_for_function('(() => { const j = HKApp.state.ocr.job; return j && j.paused && j.inFlight === 0 && j.running === false; })()', timeout=10000, polling=40)
            done_paused = await page.evaluate('HKApp.state.ocr.job.done')
            await page.wait_for_timeout(800)
            done_after_wait = await page.evaluate('HKApp.state.ocr.job.done')
            check('일시정지: 진행 중 쪽 마무리 후 멈춤', done_paused == done_after_wait and done_paused < 30, f'{done_paused} -> {done_after_wait}')
            check('일시정지: 상태 메시지', '일시정지' in await page.inner_text('#ocrProgMsg'), await page.inner_text('#ocrProgMsg'))
            check('일시정지: 버튼이 "▶ 이어하기"로 변경', '이어하기' in await page.inner_text('#btnOcrPause'), await page.inner_text('#btnOcrPause'))
            await page.screenshot(path=f'{OUT}/hakkeut-voice-v1.1.0-ocr-paused.png')
            check('비전 OCR: 동시성 3 병렬 확인', mock['max_cur'] == 3, f"max_cur={mock['max_cur']}")

            img_ok = bool(mock['images']) and mock['images'][0]['format'] == 'JPEG' and max(mock['images'][0]['size']) == 1800 and mock['images'][0]['dark'] > 0.001
            check('비전 OCR: JPEG · 긴 변 1800px · 글자 렌더 확인', img_ok, mock['images'][:1])
            p_ok = mock['prompt_ok'][0] if mock['prompt_ok'] else {}
            check('비전 OCR: 요청 문구 원문 그대로', p_ok.get('text') == f'[1쪽] {PROMPT}', p_ok.get('text'))
            check('비전 OCR: 이미지 detail=high · temperature 0 · max_tokens 4096', p_ok.get('detail') == 'high' and p_ok.get('temperature') == 0 and p_ok.get('max_tokens') == 4096, p_ok)
            check('비전 OCR: 모델 gpt-6-luna 사용', all(x == 'gpt-6-luna' for x in mock['models']) and len(mock['models']) > 0, mock['models'][:3])
            check('비전 OCR: 이미지 검증 오류 없음', len(mock['errors']) == 0, mock['errors'])

            # ---------- 4) 숨기기 → 앞쪽 완료분으로 읽기/단원 즉시 사용 ----------
            await page.click('#btnOcrHide')
            check('숨기기: 시트 닫힘', await page.is_hidden('#ocrSheetBackdrop'))
            check('숨기기: 상단 OCR 미니 바 표시', await page.is_visible('#ocrMini'))
            mini_txt = await page.inner_text('#ocrMini')
            check('숨기기: 미니 바에 "OCR N / 30쪽 · 일시정지됨"', re.search(r'OCR \d+ / 30쪽', mini_txt) is not None and '일시정지됨' in mini_txt, mini_txt)

            await page.wait_for_timeout(700)
            front = await page.evaluate("""(() => { const d = HKApp.state.docs.find(x => !x.sample);
                return { ch: d.chapters.map(c => [c.title, c.startPage, c.endPage]), p0: d.pages[0].text.slice(0, 60),
                         p0ocr: !!d.pages[0].ocr, p35empty: d.pages[35].text === '' && !d.pages[35].ocr }; })()""")
            check('앞쪽 즉시 반영: 1쪽 OCR 텍스트 저장', '제1장 감사 목적과 책임' in front['p0'] and front['p0ocr'], front['p0'])
            check('앞쪽 즉시 반영: 단원 자동 인식(감사 목적과 책임)', len(front['ch']) >= 1 and front['ch'][0][0] == '감사 목적과 책임' and front['ch'][0][1] == 1, front['ch'])
            check('앞쪽 즉시 반영: 뒤쪽 미완료 쪽은 그대로 비어 있음', front['p35empty'])

            await page.click('.nav-btn[data-tab="read"]')
            await page.wait_for_selector('#tab-read.active')
            await page.wait_for_timeout(300)
            n_sent = await page.evaluate('HKApp.state.reader.sentences.length')
            r_text = await page.inner_text('#readerText')
            check('읽기 즉시 사용: 앞쪽 OCR 문장 로드', n_sent >= 5 and '제1장 감사 목적과 책임' in r_text and '감사의 목적은' in r_text, f'{n_sent}문장 / {r_text[:50]}')
            await page.screenshot(path=f'{OUT}/hakkeut-voice-v1.1.0-ocr-reader.png')

            await page.click('.nav-btn[data-tab="docs"]')
            await page.wait_for_selector('#tab-docs.active')
            await page.wait_for_timeout(250)
            cur_sub = await page.inner_text('#docList .doc-item.current .doc-sub')
            check('자료 탭: 스캔 쪽 완료 표시', '스캔' in cur_sub and '완료' in cur_sub, cur_sub)
            check('자료 탭: OCR 이어하기 버튼', await page.is_visible(f'[data-ocr-doc="{doc_id}"]') and 'OCR 이어하기' in await page.inner_text(f'[data-ocr-doc="{doc_id}"]'))
            ch_titles = await page.eval_on_selector_all('#chapterList input.ch-title', 'els => els.map(e => e.value)')
            check('자료 탭: 단원 목록에 인식된 단원 표시', '감사 목적과 책임' in ch_titles, ch_titles)
            await page.screenshot(path=f'{OUT}/hakkeut-voice-v1.1.0-ocr-docs.png')

            # ---------- 5) 미니 바 → 시트 다시 열기 → 이어하기 → 30쪽 완료(9쪽 실패) ----------
            await page.click('#ocrMini')
            await page.wait_for_selector('#ocrProgress:not([hidden])')
            check('다시 열기: 이어하기 버튼', '이어하기' in await page.inner_text('#btnOcrPause'))
            await page.click('#btnOcrPause')
            await page.wait_for_function('HKApp.state.ocr.job && HKApp.state.ocr.job.finished === true', timeout=90000, polling=80)
            await page.wait_for_timeout(700)
            job = await page.evaluate('(() => { const j = HKApp.state.ocr.job; return {done:j.done, failed:j.failed, failedPages:j.failedPages, finished:j.finished, paused:j.paused, costUsd:j.costUsd, usagePages:j.usagePages}; })()')
            check('1차 완료: 30쪽 중 29 완료 · 1 실패(9쪽)', job['done'] == 29 and job['failed'] == 1 and job['failedPages'] == [9], job)
            check('실패 재시도 1회: 5쪽 2회 시도', mock['attempts'].get(5) == 2, mock['attempts'].get(5))
            check('실패 재시도 1회: 9쪽 2회 시도 후 실패 처리', mock['attempts'].get(9) == 2, mock['attempts'].get(9))
            check('비용: usage 토큰 기반 누적 비용 계산', job['usagePages'] == 29 and abs(job['costUsd'] - 29 * 0.00026432) < 0.0002, job)
            msg = await page.inner_text('#ocrProgMsg')
            check('완료 메시지: "29쪽 완료 · 1쪽 실패"', '29쪽 완료' in msg and '1쪽 실패' in msg and 'mock upstream 500' in msg, msg)
            check('실패 쪽 다시 시도 버튼 표시', await page.is_visible('#btnOcrRetryFailed') and '실패한 1쪽' in await page.inner_text('#btnOcrRetryFailed'), await page.inner_text('#btnOcrRetryFailed'))
            await page.screenshot(path=f'{OUT}/hakkeut-voice-v1.1.0-ocr-retry.png')
            chs30 = await page.evaluate("HKApp.state.docs.find(x => !x.sample).chapters.map(c => [c.title, c.startPage, c.endPage])")
            check('단원 5개 자동 인식 (1·8·15·22·29쪽 시작)', [c[0] for c in chs30] == ['감사 목적과 책임', '감사증거', '위험평가절차', '표본감사', '감사보고'], chs30)
            check('마지막 단원 끝 = 36쪽', chs30[-1][2] == 36, chs30[-1])
            p3 = await page.evaluate("HKApp.state.docs.find(x => !x.sample).pages[2].text")
            check('코드펜스 응답 정리(3쪽)', p3 == FIXTURE['3'], p3[:60])

            # ---------- 6) 실패한 9쪽 다시 시도 ----------
            mock['page9_fail'] = False
            await page.click('#btnOcrRetryFailed')
            await page.wait_for_function('HKApp.state.ocr.job && HKApp.state.ocr.job.finished && HKApp.state.ocr.job.total === 1 && HKApp.state.ocr.job.done === 1', timeout=20000, polling=50)
            await page.wait_for_timeout(600)
            p9 = await page.evaluate("HKApp.state.docs.find(x => !x.sample).pages[8].text")
            check('재시도 성공: 9쪽 텍스트 반영', p9 == FIXTURE['9'] and '원문 9쪽' in p9, p9[:60])
            msg2 = await page.inner_text('#ocrProgMsg')
            check('재시도 완료 메시지: 남은 6쪽 안내', '1쪽 OCR 완료' in msg2 and '남은 6쪽' in msg2, msg2)
            await page.screenshot(path=f'{OUT}/hakkeut-voice-v1.1.0-ocr-done30.png')
            await page.click('#btnOcrHide')
            check('1차 닫기 후 미니 바 숨김', await page.is_hidden('#ocrMini'))

            # ---------- 7) 이어서 나머지 31~36쪽 ----------
            await page.click(f'[data-ocr-doc="{doc_id}"]')
            await page.wait_for_selector('#ocrSetup:not([hidden])')
            await page.wait_for_timeout(200)
            check('이어하기 시트: OCR 필요 6쪽 · 완료 30쪽', await page.inner_text('#ocrNeedPages') == '6' and await page.inner_text('#ocrDonePages') == '30',
                  await page.inner_text('#ocrNeedPages') + '/' + await page.inner_text('#ocrDonePages'))
            all_chip = await page.inner_text('#ocrRangeChips .chip[data-range="all"]')
            check('이어하기 시트: 전체 (6쪽)', all_chip == '전체 (6쪽)', all_chip)
            resume_btn = await page.inner_text('#btnOcrStart')
            check('이어하기 시트: "▶ 이어서 OCR — 선택한 6쪽"', '이어서 OCR' in resume_btn and '6쪽' in resume_btn, resume_btn)
            await page.screenshot(path=f'{OUT}/hakkeut-voice-v1.1.0-ocr-resume.png')
            await page.click('#btnOcrStart')
            await page.wait_for_function('HKApp.state.ocr.job && HKApp.state.ocr.job.finished && HKApp.state.ocr.job.total === 6 && HKApp.state.ocr.job.done === 6', timeout=30000, polling=60)
            await page.wait_for_timeout(700)
            msg3 = await page.inner_text('#ocrProgMsg')
            check('전체 완료 메시지: "모든 스캔 쪽 완료!"', '6쪽 OCR 완료' in msg3 and '모든 스캔 쪽 완료!' in msg3, msg3)
            chs36 = await page.evaluate("HKApp.state.docs.find(x => !x.sample).chapters.map(c => [c.title, c.startPage, c.endPage])")
            check('단원 6개 자동 인식 (36쪽 제6장 포함)', len(chs36) == 6 and chs36[5][0] == '품질관리' and chs36[5][1] == 36, chs36)
            p36 = await page.evaluate("HKApp.state.docs.find(x => !x.sample).pages[35].text")
            check('36쪽 OCR 텍스트 반영', '제6장 품질관리' in p36 and p36 == FIXTURE['36'], p36[:60])
            await page.screenshot(path=f'{OUT}/hakkeut-voice-v1.1.0-ocr-done.png')
            await page.click('#btnOcrHide')

            # ---------- 8) 새로고침 후 영구 저장 확인 ----------
            await page.reload()
            await page.wait_for_function('window.__hkReady === true', timeout=15000)
            await page.wait_for_timeout(300)
            after = await page.evaluate("""(() => { const d = HKApp.state.docs.find(x => !x.sample);
                return { scan: d.scan, p1: d.pages[0].text.slice(0, 30), p36: d.pages[35].text.slice(0, 30),
                         ocrCount: d.pages.filter(p => p.ocr).length, chapters: d.chapters.length }; })()""")
            check('새로고침: OCR 텍스트·단원 영구 저장', '제1장 감사 목적과 책임' in after['p1'] and '제6장 품질관리' in after['p36'] and after['ocrCount'] == 36 and after['chapters'] == 6, after)
            ocr_recs = await page.evaluate("HKApp.idbAll('ocr').then(r => r.filter(x => x.docId === HKApp.state.docs.find(d => !d.sample).id).length)")
            check('IndexedDB ocr 캐시: 36쪽 기록', ocr_recs == 36, ocr_recs)
            pdf_recs = await page.evaluate("HKApp.idbAll('pdfs').then(r => r.length)")
            check('IndexedDB pdfs 원본: 1개 저장', pdf_recs == 1, pdf_recs)
            await page.click('.nav-btn[data-tab="docs"]')
            await page.wait_for_selector('#tab-docs.active')
            await page.wait_for_timeout(200)
            sub_after = await page.inner_text('#docList .doc-item.current .doc-sub')
            check('새로고침 후 자료 탭: OCR 완료 36쪽', 'OCR 완료 36쪽' in sub_after, sub_after)
            check('새로고침 후: OCR 버튼 없음(남은 쪽 0)', await page.locator(f'[data-ocr-doc="{doc_id}"]').count() == 0)
            await page.evaluate(f"HKApp.openOcrSheet('{doc_id}')")
            await page.wait_for_selector('#ocrSheetBackdrop:not([hidden])')
            await page.wait_for_timeout(200)
            done_btn = await page.inner_text('#btnOcrStart')
            check('모든 쪽 완료 상태: 버튼 "모든 쪽 OCR 완료 ✅" 비활성', '모든 쪽 OCR 완료' in done_btn and await page.is_disabled('#btnOcrStart'), done_btn)
            await page.screenshot(path=f'{OUT}/hakkeut-voice-v1.1.0-ocr-complete.png')
            await page.click('#btnOcrClose')
            check('닫기 버튼으로 시트 닫힘', await page.is_hidden('#ocrSheetBackdrop'))

            # ---------- 9) tests.html (브라우저 단위 테스트) ----------
            t = await ctx.new_page()
            await t.goto(BASE + 'tests.html')
            await t.wait_for_function('window.__testResult !== undefined', timeout=15000)
            tr = await t.evaluate('window.__testResult')
            check('tests.html: 전부 통과 (' + str(tr) + ')', tr.get('failed') == 0 and tr.get('passed', 0) >= 142, tr)
            await t.close()

            check('콘솔/페이지 오류 없음', len([e for e in errors if 'favicon' not in e and 'Failed to load resource' not in e]) == 0, errors[:4])
            await ctx.close()

            # ---------- 10) Tesseract.js 무료 경로 (스텁) ----------
            ctx2 = await b.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, locale='ko-KR')
            p2 = await ctx2.new_page()
            await p2.add_init_script(FAKE_TTS + TESS_STUB)
            api2 = {'n': 0}
            errors2 = []
            p2.on('pageerror', lambda e: errors2.append(str(e)))
            p2.on('console', lambda m: errors2.append('console:' + m.text) if m.type == 'error' else None)

            async def block_api(route):
                api2['n'] += 1
                await route.fulfill(status=400, content_type='application/json', headers={'Access-Control-Allow-Origin': '*'}, body='{}')

            await p2.route('https://apimaster.ai/v1/**', block_api)
            await p2.goto(BASE)
            await p2.wait_for_function('window.__hkReady === true', timeout=15000)
            await p2.click('.nav-btn[data-tab="docs"]')
            await p2.wait_for_selector('#tab-docs.active')
            await p2.set_input_files('#pdfInput', SCAN_PDF)
            await p2.wait_for_selector('#ocrSheetBackdrop:not([hidden])', timeout=30000)
            await p2.wait_for_timeout(300)
            check('Tesseract: API 키 없으면 무료 Tesseract 자동 선택', await p2.evaluate("document.querySelector('input[name=\"ocrEngine\"]:checked').value") == 'tesseract')
            check('Tesseract: 선택 카드 강조', await p2.evaluate("document.querySelector('.engine-card[data-engine-card=\"tesseract\"]').classList.contains('selected')"))
            check('Tesseract: 비전 옵션 숨김', await p2.is_hidden('#ocrVisionOpts'))
            await p2.click('#ocrRangeChips .chip[data-range="custom"]')
            await p2.fill('#ocrCustomRange', '1-2')
            await p2.wait_for_timeout(100)
            check('Tesseract: 2쪽 선택 · 예상 비용 무료', await p2.inner_text('#ocrSelCount') == '2쪽' and '무료' in await p2.inner_text('#ocrEstCost'),
                  await p2.inner_text('#ocrSelCount') + ' / ' + await p2.inner_text('#ocrEstCost'))
            await p2.set_viewport_size({'width': 390, 'height': 1100})
            await p2.wait_for_timeout(200)
            await p2.screenshot(path=f'{OUT}/hakkeut-voice-v1.1.0-ocr-tesseract.png')
            await p2.set_viewport_size({'width': 390, 'height': 844})
            await p2.click('#btnOcrStart')
            await p2.wait_for_function('HKApp.state.ocr.job && HKApp.state.ocr.job.finished && HKApp.state.ocr.job.done === 2', timeout=25000, polling=60)
            await p2.wait_for_timeout(600)
            d2 = await p2.evaluate("""(() => { const d = HKApp.state.docs.find(x => !x.sample);
                return { t0: d.pages[0].text, e0: d.pages[0].ocrEngine, m0: d.pages[0].ocrModel, ocrFlags: d.pages.slice(0,3).map(p => !!p.ocr) }; })()""")
            check('Tesseract: 인식 텍스트 저장 · engine=tesseract', 'Tesseract 가짜 인식 결과' in d2['t0'] and d2['e0'] == 'tesseract' and d2['ocrFlags'] == [True, True, False], d2)
            calls = await p2.evaluate('window.__tessCalls')
            kinds = [c.get('kind') for c in calls]
            create = [c for c in calls if c.get('kind') == 'create']
            recogs = [c for c in calls if c.get('kind') == 'recognize']
            check('Tesseract: createWorker("kor+eng", 1) 1회', len(create) == 1 and create[0].get('lang') == 'kor+eng' and create[0].get('oem') == 1, create)
            check('Tesseract: recognize 2회 · 캔버스 긴 변 1800px', len(recogs) == 2 and all(max(c['w'], c['h']) == 1800 for c in recogs), recogs)
            check('Tesseract: 완료 후 worker terminate', 'terminate' in kinds, kinds)
            check('Tesseract: APIMaster API 호출 0회', api2['n'] == 0, api2['n'])
            msg4 = await p2.inner_text('#ocrProgMsg')
            check('Tesseract: 완료 메시지 · 남은 34쪽 안내', '2쪽 OCR 완료' in msg4 and '남은 34쪽' in msg4, msg4)
            meta4 = await p2.inner_text('#ocrProgMeta')
            check('Tesseract: 진행 메타 Tesseract.js (kor+eng)', 'Tesseract.js (kor+eng)' in meta4, meta4)
            await p2.screenshot(path=f'{OUT}/hakkeut-voice-v1.1.0-ocr-tesseract-done.png')
            check('Tesseract: 콘솔/페이지 오류 없음', len([e for e in errors2 if 'favicon' not in e and 'Failed to load resource' not in e]) == 0, errors2[:4])
            await ctx2.close()
            await b.close()

    asyncio.run(run())
    httpd.shutdown()

    passed = sum(1 for c in checks if c[1])
    for name, ok, detail in checks:
        print(('PASS ' if ok else 'FAIL ') + name + ('' if ok else ' — ' + detail))
    print(f'\nOCR e2e: {passed}/{len(checks)} passed')
    print('mock: calls=%d max_concurrent=%d attempts=%s' % (mock['calls'], mock['max_cur'], dict(sorted(mock['attempts'].items(), key=lambda x: int(x[0])))))
    sys.exit(0 if passed == len(checks) else 1)


if __name__ == '__main__':
    main()
