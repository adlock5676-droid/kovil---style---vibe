/* 두다종합환경 — 공통 스크립트 */

// ▼ 여기만 바꾸면 사이트 전체의 전화번호가 한 번에 바뀝니다. 예: "010-1234-5678"
const SITE = {
  phone: "010-0000-0000", // 임시 번호입니다. 실제 번호로 바꿔 주세요.
  kakao: "", // 카카오톡 오픈 프로필(오픈채팅) 주소를 넣으면 모든 카카오톡 버튼이 연결됩니다. 예: "https://open.kakao.com/o/xxxx"
};

// 상담 버튼(전화 + 카카오톡): PC는 오른쪽 아래, 모바일은 화면 아래 바
(() => {
  const phoneIco = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/></svg>';
  const talkIco = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 3.5c-5.25 0-9.5 3.3-9.5 7.4 0 2.6 1.75 4.9 4.4 6.2l-.9 3.4c-.1.4.3.7.65.45l4-2.7c.45.05.9.05 1.35.05 5.25 0 9.5-3.3 9.5-7.4S17.25 3.5 12 3.5z"/></svg>';
  const kakao = (cls, text) => {
    const a = document.createElement("a");
    a.className = cls;
    a.innerHTML = talkIco + text;
    if (SITE.kakao) { a.href = SITE.kakao; a.target = "_blank"; a.rel = "noopener"; }
    else a.href = "#contact"; // 주소를 받기 전까지는 연락처 구간으로 이동
    return a;
  };
  // 헤더와 아래 바의 전화 버튼: "전화 상담" 글자 대신 번호를 바로 보여 줍니다.
  document.querySelectorAll(".header__call, .callbar .btn--call").forEach((el) => {
    [...el.childNodes].forEach((n) => { if (n.nodeType === 3) n.remove(); });
    const num = document.createElement("b");
    num.setAttribute("data-phone-text", "");
    el.appendChild(num);
    el.setAttribute("aria-label", "전화 상담");
  });
  const headCall = document.querySelector(".header__call");
  if (headCall) headCall.before(kakao("header__kakao", "카톡 문의"));
  const bar = document.querySelector(".callbar");
  if (bar) bar.appendChild(kakao("btn btn--kakao", "카톡 문의"));
  const dock = document.createElement("div");
  dock.className = "dock";
  dock.setAttribute("aria-label", "상담 연결");
  dock.appendChild(kakao("dock__btn dock__btn--kakao", "카카오톡 상담"));
  const tel = document.createElement("a");
  tel.className = "dock__btn dock__btn--tel";
  tel.setAttribute("data-phone", "");
  tel.href = "#contact";
  tel.innerHTML = phoneIco + '전화 상담 <b data-phone-text></b>';
  dock.appendChild(tel);
  document.body.appendChild(dock);
})();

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

// 카드뉴스 자동 흐름: 카드를 한 벌 더 붙여 끊김 없이 옆으로 흐르게 합니다.
// 마우스를 올리거나 손으로 만지는 동안에는 멈추고, 손으로 넘길 수도 있습니다.
document.querySelectorAll("[data-auto]").forEach((list) => {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const originals = Array.from(list.children);
  if (!originals.length) return;
  for (let copy = 0; copy < 2; copy += 1) {
    originals.forEach((item) => {
      const clone = item.cloneNode(true);
      clone.setAttribute("aria-hidden", "true");
      list.appendChild(clone);
    });
  }
  list.classList.add("is-auto");

  const SPEED = Number(list.dataset.speed) || 40; // 1초에 움직이는 거리(px)
  let paused = false;
  let visible = true;
  // 첫 화면: 양옆 여백 없이, 첫 카드가 화면 한가운데에 오도록 맞춥니다.
  const loopStart = list.children[originals.length].offsetLeft - originals[0].offsetLeft;
  const centre = originals[0].offsetLeft + originals[0].offsetWidth / 2 - list.clientWidth / 2;
  let pos = ((centre % loopStart) + loopStart) % loopStart;
  list.scrollLeft = pos;
  let last = 0;
  let resumeTimer;

  const pause = () => { paused = true; clearTimeout(resumeTimer); };
  const resume = (delay) => {
    clearTimeout(resumeTimer);
    resumeTimer = setTimeout(() => { pos = list.scrollLeft; paused = false; }, delay);
  };
  list.addEventListener("mouseenter", pause);
  list.addEventListener("mouseleave", () => resume(0));
  list.addEventListener("touchstart", pause, { passive: true });
  list.addEventListener("touchend", () => resume(2500), { passive: true });
  list.addEventListener("focusin", pause);
  list.addEventListener("focusout", () => resume(0));

  if ("IntersectionObserver" in window) {
    new IntersectionObserver((entries) => { visible = entries[0].isIntersecting; }).observe(list);
  }

  const tick = (now) => {
    const dt = Math.min(now - (last || now), 100);
    last = now;
    const loop = list.children[originals.length].offsetLeft - originals[0].offsetLeft;
    if (!paused && visible && loop > 0) {
      pos += (SPEED * dt) / 1000;
      if (pos >= loop) pos -= loop;
      list.scrollLeft = pos;
    } else if (loop > 0 && list.scrollLeft >= loop) {
      list.scrollLeft -= loop;
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
});

// 영상 자리: data-video에 적힌 파일이 images 폴더에 있으면 자동으로 채웁니다.
// 파일이 없으면 주황색 안내 문구가 그대로 남습니다.
document.querySelectorAll("[data-video]").forEach((slot) => {
  const video = document.createElement("video");
  video.muted = true;
  video.loop = true;
  video.playsInline = true;
  video.preload = "metadata";
  video.setAttribute("aria-hidden", "true");
  video.addEventListener("loadeddata", () => {
    slot.prepend(video);
    slot.classList.add("has-video");
    if (!matchMedia("(prefers-reduced-motion: reduce)").matches) video.play().catch(() => {});
  }, { once: true });
  video.src = slot.dataset.video;
});

// 숫자 올라가는 효과: data-count="8320" 이 화면 가운데쯤 올라오면 0부터 올라갑니다.
(() => {
  const els = document.querySelectorAll("[data-count]");
  if (!els.length) return;
  const fmt = (n) => Math.round(n).toLocaleString("ko-KR");
  const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const run = (el) => {
    const end = Number(el.dataset.count);
    const dur = 4000;
    let t0;
    const step = (t) => {
      t0 = t0 || t;
      const p = Math.min((t - t0) / dur, 1);
      el.textContent = fmt(end * (1 - Math.pow(1 - p, 2.2))); // 천천히 올라가다 끝에서 부드럽게 멈춤
      if (p < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  };
  if (still || !("IntersectionObserver" in window)) return; // 글자는 이미 최종 숫자입니다.
  const io = new IntersectionObserver((entries) => {
    entries.forEach((e) => {
      if (!e.isIntersecting) return;
      io.unobserve(e.target);
      setTimeout(() => run(e.target), 500); // 화면에 자리 잡고 나서 반 박자 뒤에 시작
    });
  }, { threshold: 1, rootMargin: "0px 0px -30% 0px" }); // 숫자가 화면 아래 30%를 지나 올라왔을 때
  els.forEach((el) => { el.textContent = "0"; io.observe(el); });
})();
