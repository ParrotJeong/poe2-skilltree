# PoE2 패시브 스킬 트리

Path of Exile 2 패시브 스킬 트리를 브라우저에서 둘러보고 직접 찍어 볼 수 있는 뷰어입니다.

## 기능

- 클래스·전직 선택, 노드 할당/해제, 패시브·전직 포인트와 능력치 합계 표시
- 노드 이름·효과 검색 (한글/영문)
- 찍은 노드의 효과 요약
- 빌드 코드 복사·불러오기 (주소의 `#` 뒤에도 저장되어 링크로 공유 가능)
- 한국어 / English 전환 — 공식 한글 문구가 없는 항목은 "비공식 번역"으로 표시
- 마우스: 드래그 이동, 휠 확대/축소, 올리면 설명, 클릭으로 할당/해제
- 터치: 드래그·핀치, 노드를 누르면 설명 카드가 뜨고 한 번 더 누르거나 카드의 버튼으로 할당/해제
- 직업 패널 접기/펼치기 (좁은 화면에서 트리를 넓게 보기)

## 실행

빌드 과정이 없는 정적 사이트입니다. `index.html`을 브라우저로 열거나, 폴더를 그대로 정적 호스팅(GitHub Pages 등)에 올리면 됩니다.

## 데이터 다시 만들기

`data/`와 `assets/`는 `tools/`의 스크립트로 생성한 결과물입니다.

```sh
# 트리 데이터·스프라이트 (GGG의 poe2-skilltree-export 폴더 기준)
python tools/build_data.py <export 폴더>

# 영문/한국어 데이터 한 쌍에서 공식 영→한 사전 추출
python tools/extract_official_ko.py <영문 data.json> <한국어 data.json> tools/i18n/official-<버전>.json

# 한국어 문구 (data/ko.js)
python tools/build_ko.py <export 폴더> [--missing <출력 json>]
```

## 안내

팬이 만든 비공식 도구이며 Grinding Gear Games와 관련이 없습니다. 게임 데이터와 이미지의 권리는 Grinding Gear Games에 있습니다.
