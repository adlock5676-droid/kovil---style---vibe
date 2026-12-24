/* 두다종합환경 — 공통 스크립트 */

// ▼ 여기만 바꾸면 사이트 전체의 전화번호가 한 번에 바뀝니다. 예: "010-1234-5678"
const SITE = {
  phone: "010-0000-0000", // 임시 번호입니다. 실제 번호로 바꿔 주세요.
};

// 전화번호 채우기
document.querySelectorAll("[data-phone]").forEach((el) => {
  // 번호를 글자로 보여 줄 자리(data-phone-text)가 있을 때만 글자를 바꿉니다.
  const label = el.matches("[data-phone-text]") ? el : el.querySelector("[data-phone-text]");
  if (SITE.phone && el.tagName === "A") el.href = "tel:" + SITE.phone.replace(/[^0-9+]/g, "");
  if (label) label.textContent = SITE.phone || "전화번호 입력 필요";
});

// 헤더: 스크롤하면 배경 채우기
const header = document.querySelector(".header");
const onScroll = () => header.classList.toggle("is-solid", "solid" in header.dataset || window.scrollY > 24);
onScroll();
window.addEventListener("scroll", onScroll, { passive: true });

// 모바일 메뉴
const menuBtn = document.querySelector(".menu-btn");
const nav = document.querySelector(".nav");
if (menuBtn && nav) {
  menuBtn.addEventListener("click", () => {
    const open = nav.classList.toggle("is-open");
    menuBtn.setAttribute("aria-expanded", String(open));
    if (open) header.classList.add("is-solid");
    else onScroll();
  });
  nav.addEventListener("click", (e) => {
    if (e.target.closest("a")) {
      nav.classList.remove("is-open");
      menuBtn.setAttribute("aria-expanded", "false");
    }
  });
}

// 로고 띠배너: 끊김 없이 흐르도록 목록을 한 번 더 이어 붙입니다.
document.querySelectorAll(".marquee__track").forEach((track) => {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  [...track.children].forEach((item) => {
    const copy = item.cloneNode(true);
    copy.setAttribute("aria-hidden", "true");
    track.appendChild(copy);
  });
  track.classList.add("is-moving");
});

// 사진 자리: images 폴더에 같은 이름의 파일을 넣으면 자동으로 표시됩니다.
document.querySelectorAll("[data-img]").forEach((el) => {
  const src = el.dataset.img;
  const img = new Image();
  img.onload = () => {
    el.style.backgroundImage = `url("${src}")`;
    el.classList.add("has-img");
    if (el.dataset.alt) {
      el.setAttribute("role", "img");
      el.setAttribute("aria-label", el.dataset.alt);
    }
  };
  img.src = src;
});

// 스크롤 등장
const reveals = document.querySelectorAll(".reveal");
if ("IntersectionObserver" in window && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
  const io = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          entry.target.classList.add("is-in");
          io.unobserve(entry.target);
        }
      });
    },
    { threshold: 0.12, rootMargin: "0px 0px -6% 0px" }
  );
  reveals.forEach((el) => io.observe(el));
} else {
  reveals.forEach((el) => el.classList.add("is-in"));
}

// 배경 영상: 움직임 줄이기를 켠 사용자에게는 정지 화면만 보여 줍니다.
if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
  document.querySelectorAll(".hero__media video, .banner__media video").forEach((video) => {
    video.removeAttribute("autoplay");
    video.pause();
  });
}
