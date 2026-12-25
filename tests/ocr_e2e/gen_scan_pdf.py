#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""36쪽 스캔 이미지 PDF(텍스트 레이어 없음) + 페이지별 원문 fixture 생성."""
import json, os, sys
import fitz

OUT = os.path.dirname(os.path.abspath(__file__))
FONT = '/usr/share/fonts/pickle-hwp/NotoSansCJKkr-Regular.ttf'

CHAPTERS = {
    1: '제1장 감사 목적과 책임',
    8: '제2장 감사증거',
    15: '제3장 위험평가절차',
    22: '제4장 표본감사',
    29: '제5장 감사보고',
    36: '제6장 품질관리',
}

BODY_TOPICS = [
    '감사의 목적은 재무제표가 모든 중요한 점에서 일반기업회계기준에 따라 작성되었는지에 대한 의견을 표명하는 것이다.',
    '경영진은 재무제표의 작성과 표시 및 내부통제의 설계와 운영에 대한 책임이 있다.',
    '감사인은 감사계획을 수립하고 감사증거를 수집 평가하여 의견을 형성할 책임이 있다.',
    '감사인의 의견은 합리적 확신을 제공하며 절대적 확신을 제공하지는 않는다.',
    '감사위험은 중요왜곡표시위험과 적발위험이 결합된 개념이다.',
    '충분성은 감사증거의 양을 의미하고 적합성은 감사증거의 질을 의미한다.',
    '감사인은 외부 독립된 제3자로부터 직접 받은 감사증거를 더 신뢰한다.',
    '위험평가절차에는 경영진과의 문의, 분석적절차, 관찰 및 검사가 포함된다.',
    '표본감사는 모집단의 일부를 선택하여 검사하는 절차이며 표본위험은 표본이 모집단을 대표하지 못할 위험이다.',
    '감사인은 중요성 수준을 결정하고 수행위험을 낮추기 위해 실증절차의 성격 시기 범위를 정한다.',
    '감사보고서에는 의견 문단과 감사의견의 근거 문단이 포함된다.',
    '핵심감사사항은 상장기업 감사에서 감사인이 가장 중요하게 판단한 사항이다.',
    '품질관리제도는 회계법인이 수행하는 감사의 품질을 합리적으로 보장하기 위한 제도이다.',
]


def make_fixture():
    pages = {}
    for p in range(1, 37):
        lines = []
        if p in CHAPTERS:
            lines.append(CHAPTERS[p])
        lines.append(f'[원문 {p}쪽] ' + BODY_TOPICS[(p - 1) % len(BODY_TOPICS)])
        lines.append(BODY_TOPICS[(p + 3) % len(BODY_TOPICS)])
        lines.append(BODY_TOPICS[(p + 7) % len(BODY_TOPICS)])
        lines.append(f'{p}쪽 — 하끝 회계감사 요약 스캔 테스트 페이지입니다.')
        pages[str(p)] = '\n'.join(lines)
    return pages


def main():
    fixture = make_fixture()
    with open(os.path.join(OUT, 'fixture.json'), 'w', encoding='utf-8') as f:
        json.dump(fixture, f, ensure_ascii=False, indent=1)

    # 1) 각 쪽을 글자 있는 PDF로 만들고 2배율 래스터화 → 이미지 PNG
    imgs = []
    tmp = fitz.open()
    for p in range(1, 37):
        page = tmp.new_page(width=595, height=842)
        y = 72
        lines = fixture[str(p)].split('\n')
        for idx, line in enumerate(lines):
            if not line.strip():
                y += 16
                continue
            is_head = (p in CHAPTERS and idx == 0)
            fs = 21 if is_head else 12.5
            # 긴 줄은 대략 42자에서 줄바꿈
            chunk = line
            while len(chunk) > 0:
                part = chunk[:40]
                chunk = chunk[40:]
                page.insert_text((56, y), part, fontsize=fs, fontname='noto', fontfile=FONT, color=(0.08, 0.08, 0.1))
                y += (fs + 12) if is_head else 25
            if is_head:
                y += 8
        pix = page.get_pixmap(matrix=fitz.Matrix(2, 2), colorspace=fitz.csGRAY)
        imgs.append(pix.tobytes('png'))
    tmp.close()

    # 2) 이미지 전용 PDF(텍스트 레이어 없음)
    scan = fitz.open()
    for png in imgs:
        page = scan.new_page(width=595, height=842)
        page.insert_image(fitz.Rect(0, 0, 595, 842), stream=png)
    out_pdf = os.path.join(OUT, 'scan_hakkeut_36p.pdf')
    scan.save(out_pdf, deflate=True)
    scan.close()

    # 3) 진짜 스캔 PDF인지 검증: 텍스트 추출 결과가 비어 있어야 함
    chk = fitz.open(out_pdf)
    total_text = sum(len(pg.get_text().strip()) for pg in chk)
    print('pages:', chk.page_count, 'size:', os.path.getsize(out_pdf), 'bytes', 'extractable_text_chars:', total_text)
    chk.close()


if __name__ == '__main__':
    main()
