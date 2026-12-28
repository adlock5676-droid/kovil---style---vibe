/* 가장 먼저 도는 짧은 스크립트
   - <html> 에 js 표시를 붙입니다. 이 표시가 있을 때만 "스크롤하면 나타나는 효과"를 위해 내용을 잠시 숨깁니다.
   - main.js 가 3초 안에 돌지 않으면(막혔거나 오류가 났으면) 표시를 떼어 숨긴 내용을 그대로 보여 줍니다.
     스크립트가 전혀 돌지 않는 환경에서는 처음부터 숨기지 않습니다. */
(function (doc, win) {
  var root = doc.documentElement;
  root.classList.add("js");
  win.setTimeout(function () {
    if (!win.Duda || !win.Duda.controller) root.classList.remove("js");
  }, 3000);
})(document, window);
