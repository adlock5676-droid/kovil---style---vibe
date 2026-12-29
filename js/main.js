/* 두다종합환경 — 공통 스크립트
   - 파일을 그냥 열어도(서버 없이도) 아래 DEFAULT_SITE 값으로 그대로 동작합니다.
   - 서버(npm start)로 띄우면 data/site.json 의 값을 받아 와 전화번호 등을 바꿉니다.
     서버가 규칙에 맞지 않는 값을 보내면 그 항목은 쓰지 않고 아래 기본값을 그대로 둡니다. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./site-rules.js"));
  else {
    root.Duda = factory(root.DudaRules);
    root.Duda.controller = root.Duda.init(root);
  }
})(typeof self !== "undefined" ? self : this, function (rules) {
  "use strict";

  // ▼ 서버 없이 볼 때 쓰는 기본값입니다. 서버로 띄울 때는 data/site.json 을 고치세요.
  const DEFAULT_SITE = {
    phone: "010-5966-5676",
    kakao: "https://open.kakao.com/o/scLM1p3i", // 카카오톡 오픈채팅 주소
    company: { owner: "박주영", bizNo: "464-87-03916", address: "전남광주통합특별시 북구 금남로 75, 8층(유동, 제니스타워)" },
  };
  // 임시 번호는 화면에 보이기만 하고, 눌러도 전화가 걸리지 않습니다(엉뚱한 곳으로 전화가 가지 않도록).
  const PLACEHOLDER_PHONE = "010-0000-0000";
  const canDial = (phone) => Boolean(phone) && phone !== PLACEHOLDER_PHONE;
  const CACHE_KEY = "duda.site"; // 지난번에 서버에서 받은 값을 브라우저에 적어 두는 이름
  const COMPANY_LABELS = { 대표: "owner", 사업자등록번호: "bizNo", 주소: "address" };
  const PHONE_ICO = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/></svg>';
  const TALK_ICO = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 3.5c-5.25 0-9.5 3.3-9.5 7.4 0 2.6 1.75 4.9 4.4 6.2l-.9 3.4c-.1.4.3.7.65.45l4-2.7c.45.05.9.05 1.35.05 5.25 0 9.5-3.3 9.5-7.4S17.25 3.5 12 3.5z"/></svg>';

  /* 서버가 준 값을 검사해, 통과한 항목만 기본값 위에 덮어씁니다. */
  function mergeSite(base, raw) {
    const result = rules.validateSite(raw);
    const bad = (name) => result.errors.indexOf(name) !== -1;
    if (bad("site")) return { site: base, errors: result.errors };
    const company = {};
    Object.keys(base.company).forEach((key) => {
      company[key] = bad("company") || bad("company." + key) ? base.company[key] : result.value.company[key];
    });
    return {
      site: {
        phone: bad("phone") ? base.phone : result.value.phone,
        kakao: bad("kakao") ? base.kakao : result.value.kakao,
        company: company,
      },
      errors: result.errors,
    };
  }

  function init(win) {
    // 같은 화면에서 두 번 불려도 한 번만 준비합니다(버튼 동작·기록이 두 배가 되지 않게).
    if (win.__dudaController) return win.__dudaController;
    const doc = win.document;
    const reduced = typeof win.matchMedia === "function" && win.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const hasIO = typeof win.IntersectionObserver === "function";
    const raf = typeof win.requestAnimationFrame === "function" ? (fn) => win.requestAnimationFrame(fn) : (fn) => win.setTimeout(() => fn(Date.now()), 16);
    const state = { site: DEFAULT_SITE, errors: [], online: false };

    // 상담 버튼(전화 + 카카오톡): PC는 오른쪽 아래, 모바일은 화면 아래 바
    const kakaoLink = (cls, text) => {
      const a = doc.createElement("a");
      a.className = cls;
      a.setAttribute("data-kakao", "");
      a.innerHTML = TALK_ICO + text;
      return a;
    };
    if (!doc.querySelector(".dock")) {
      // 헤더와 아래 바의 전화 버튼: "전화 상담" 글자 대신 번호를 바로 보여 줍니다.
      doc.querySelectorAll(".header__call, .callbar .btn--call").forEach((el) => {
        Array.from(el.childNodes).forEach((n) => {
          if (n.nodeType === 3) n.remove();
        });
        const num = doc.createElement("b");
        num.setAttribute("data-phone-text", "");
        el.appendChild(num);
        el.setAttribute("aria-label", "전화 상담");
      });
      const headCall = doc.querySelector(".header__call");
      if (headCall) headCall.before(kakaoLink("header__kakao", "카톡 문의"));
      const bar = doc.querySelector(".callbar");
      if (bar) bar.appendChild(kakaoLink("btn btn--kakao", "카톡 문의"));
      const dock = doc.createElement("div");
      dock.className = "dock";
      dock.setAttribute("aria-label", "상담 연결");
      dock.appendChild(kakaoLink("dock__btn dock__btn--kakao", "카카오톡 상담"));
      const tel = doc.createElement("a");
      tel.className = "dock__btn dock__btn--tel";
      tel.setAttribute("data-phone", "");
      tel.href = "#contact";
      tel.innerHTML = PHONE_ICO + "전화 상담 <b data-phone-text></b>";
      dock.appendChild(tel);
      doc.body.appendChild(dock);
    }

    /* 전화번호·카카오톡 주소·사업자 정보를 화면에 채웁니다. 여러 번 불러도 됩니다.
       pending 이 참이면 "서버 답을 기다리는 중"입니다. 이때는 번호 자리에 임시 번호 대신 "전화 상담" 글자를 둡니다. */
    function applySite(site, pending) {
      state.site = site;
      const waiting = pending === true;
      doc.querySelectorAll("[data-phone]").forEach((el) => {
        // 번호를 글자로 보여 줄 자리(data-phone-text)가 있을 때만 글자를 바꿉니다.
        const label = el.matches("[data-phone-text]") ? el : el.querySelector("[data-phone-text]");
        if (el.tagName === "A") el.setAttribute("href", canDial(site.phone) ? "tel:" + site.phone.replace(/[^0-9]/g, "") : "#contact");
        if (label) label.textContent = waiting ? (label.closest(".dock__btn") ? "" : "전화 상담") : site.phone || "전화번호 입력 필요";
      });
      doc.querySelectorAll("a[data-kakao]").forEach((a) => {
        if (site.kakao) {
          a.href = site.kakao;
          a.target = "_blank";
          a.rel = "noopener";
        } else {
          a.href = "#contact"; // 주소를 받기 전까지는 연락처 구간으로 이동
          a.removeAttribute("target");
          a.removeAttribute("rel");
        }
      });
      doc.querySelectorAll(".footer dl > div").forEach((row) => {
        const dt = row.querySelector("dt");
        const dd = row.querySelector("dd");
        const key = dt && dd ? COMPANY_LABELS[dt.textContent.trim()] : undefined;
        if (key && site.company[key]) dd.textContent = site.company[key];
      });
    }
    /* 지난번에 서버에서 받아 적어 둔 값. 없거나 규칙에 맞지 않으면 null. */
    const storage = () => {
      try {
        return win.localStorage || null;
      } catch (err) {
        return null; // 저장소를 막아 둔 브라우저
      }
    };
    function readCache() {
      try {
        const merged = mergeSite(DEFAULT_SITE, JSON.parse(storage().getItem(CACHE_KEY)));
        return merged.errors.length ? null : merged.site;
      } catch (err) {
        return null;
      }
    }
    function writeCache(site) {
      try {
        storage().setItem(CACHE_KEY, JSON.stringify(site));
      } catch (err) {
        /* 적어 두지 못해도 화면에는 영향이 없습니다. */
      }
    }
    // 서버에 물어볼 수 있는 환경인지(파일로 연 화면·규칙 파일이 없는 화면에서는 묻지 않습니다)
    const online = Boolean(rules) && /^https?:$/.test(win.location.protocol) && typeof win.fetch === "function";
    // 첫 화면: 서버에 물어볼 예정이면, 지난번 값이 있으면 그것을, 없으면 "전화 상담" 글자를 먼저 보여 줍니다.
    // (답을 기다리는 동안 임시 번호가 손님 눈에 보이지 않게 하기 위해서입니다.)
    const cached = online ? readCache() : null;
    if (cached) applySite(cached);
    else applySite(DEFAULT_SITE, online);

    // 헤더: 스크롤하면 배경 채우기
    const header = doc.querySelector(".header");
    const onScroll = () => {
      if (header) header.classList.toggle("is-solid", "solid" in header.dataset || win.scrollY > 24);
    };
    onScroll();
    win.addEventListener("scroll", onScroll, { passive: true });

    // 모바일 메뉴
    const menuBtn = doc.querySelector(".menu-btn");
    const nav = doc.querySelector(".nav");
    if (menuBtn && nav) {
      const setOpen = (open) => {
        nav.classList.toggle("is-open", open);
        menuBtn.setAttribute("aria-expanded", String(open));
        menuBtn.setAttribute("aria-label", open ? "메뉴 닫기" : "메뉴 열기");
        if (open && header) header.classList.add("is-solid");
        else onScroll();
      };
      menuBtn.addEventListener("click", (e) => {
        const open = !nav.classList.contains("is-open");
        setOpen(open);
        // 키보드(Enter·Space)로 열었을 때는 초점을 메뉴의 첫 링크로 옮깁니다.
        const first = nav.querySelector("a");
        if (open && e.detail === 0 && first) first.focus();
      });
      // 초점이 메뉴 밖(버튼 제외)으로 나가면 닫습니다.
      nav.addEventListener("focusout", (e) => {
        if (!nav.classList.contains("is-open")) return;
        const to = e.relatedTarget;
        if (to && !nav.contains(to) && to !== menuBtn) setOpen(false);
      });
      nav.addEventListener("click", (e) => {
        if (e.target.closest("a")) setOpen(false);
      });
      doc.addEventListener("keydown", (e) => {
        if (e.key === "Escape" && nav.classList.contains("is-open")) setOpen(false);
      });
      // 메뉴 바깥을 누르면 닫습니다.
      doc.addEventListener("click", (e) => {
        if (!nav.classList.contains("is-open")) return;
        if (nav.contains(e.target) || menuBtn.contains(e.target)) return;
        setOpen(false);
      });
    }

    // 로고 띠배너: 끊김 없이 흐르도록 목록을 한 번 더 이어 붙입니다.
    if (!reduced) {
      doc.querySelectorAll(".marquee__track:not(.is-moving)").forEach((track) => {
        Array.from(track.children).forEach((item) => {
          const copy = item.cloneNode(true);
          copy.setAttribute("aria-hidden", "true");
          track.appendChild(copy);
        });
        track.classList.add("is-moving");
      });
    }

    // 사진 자리: images 폴더에 같은 이름의 파일을 넣으면 자동으로 표시됩니다.
    doc.querySelectorAll("[data-img]").forEach((el) => {
      const src = el.dataset.img;
      if (!src) return;
      const img = new win.Image();
      img.onload = () => {
        // 자동으로 흐르는 줄은 카드를 복제해 붙이므로, 같은 사진을 쓰는 복제본에도 함께 넣습니다.
        doc.querySelectorAll("[data-img]").forEach((box) => {
          if (box.dataset.img !== src) return;
          box.style.backgroundImage = 'url("' + src.replace(/["\\\n\r]/g, "") + '")';
          box.classList.add("has-img");
          if (box.dataset.alt && !box.closest('[aria-hidden="true"]')) {
            box.setAttribute("role", "img");
            box.setAttribute("aria-label", box.dataset.alt);
          }
        });
      };
      img.src = src;
    });

    // 스크롤 등장
    const reveals = doc.querySelectorAll(".reveal");
    if (hasIO && !reduced) {
      const io = new win.IntersectionObserver(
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
    if (reduced) {
      doc.querySelectorAll(".hero__media video, .banner__media video").forEach((video) => {
        video.removeAttribute("autoplay");
        video.pause();
      });
    }

    // 카드뉴스 자동 흐름: 카드를 한 벌 더 붙여 끊김 없이 옆으로 흐르게 합니다.
    // 마우스를 올리거나 손으로 만지는 동안에는 멈추고, 손으로 넘길 수도 있습니다.
    if (!reduced) {
      doc.querySelectorAll("[data-auto]:not(.is-auto)").forEach((list) => {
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

        const speed = Number(list.dataset.speed) > 0 ? Number(list.dataset.speed) : 40; // 1초에 움직이는 거리(px)
        const loopWidth = () => list.children[originals.length].offsetLeft - originals[0].offsetLeft;
        let paused = false;
        let visible = true;
        let last = 0;
        let resumeTimer;
        let running = false;
        let touchedAt = -Infinity;
        // 첫 화면: 양옆 여백 없이, 첫 카드가 화면 한가운데에 오도록 맞춥니다.
        const first = loopWidth();
        const centre = originals[0].offsetLeft + originals[0].offsetWidth / 2 - list.clientWidth / 2;
        let pos = first > 0 ? ((centre % first) + first) % first : 0;
        list.scrollLeft = pos;

        const pause = () => {
          paused = true;
          win.clearTimeout(resumeTimer);
        };
        const resume = (delay) => {
          win.clearTimeout(resumeTimer);
          resumeTimer = win.setTimeout(() => {
            pos = list.scrollLeft;
            paused = false;
          }, delay);
        };
        // 휴대전화에서 한 번 톡 누르면 브라우저가 "마우스 올림"과 "초점" 신호도 함께 보냅니다.
        // 그 신호 때문에 흐름이 멈춘 채 굳지 않도록, 손으로 만진 직후의 마우스 신호와 키보드가 아닌 초점은 무시합니다.
        const touched = () => {
          touchedAt = Date.now();
        };
        const keyboardFocus = (el) => {
          try {
            return el.matches(":focus-visible");
          } catch (err) {
            return true; // 이 표시를 모르는 브라우저에서는 예전처럼 멈춥니다.
          }
        };
        list.addEventListener("mouseenter", () => {
          if (Date.now() - touchedAt > 1000) pause();
        });
        list.addEventListener("mouseleave", () => resume(0));
        list.addEventListener(
          "touchstart",
          () => {
            touched();
            pause();
          },
          { passive: true }
        );
        const release = () => {
          touched();
          resume(2500);
        };
        list.addEventListener("touchend", release, { passive: true });
        list.addEventListener("touchcancel", release, { passive: true });
        list.addEventListener("focusin", (e) => {
          if (keyboardFocus(e.target)) pause();
        });
        list.addEventListener("focusout", () => {
          if (Date.now() - touchedAt > 1000) resume(0);
        });

        const tick = (now) => {
          // 화면 밖에 있는 동안에는 돌지 않습니다(배터리·성능). 다시 보이면 아래에서 새로 시작합니다.
          if (!visible) {
            running = false;
            return;
          }
          const dt = Math.min(Math.max(now - (last || now), 0), 100);
          last = now;
          const loop = loopWidth();
          if (!paused && loop > 0) {
            pos += (speed * dt) / 1000;
            if (pos >= loop) pos %= loop;
            list.scrollLeft = pos;
          } else if (loop > 0 && list.scrollLeft >= loop) {
            list.scrollLeft -= loop;
          } else if (loop > 0 && paused && list.scrollLeft <= 0) {
            list.scrollLeft += loop; // 손으로 처음 쪽으로 넘기다 벽에 닿지 않게 한 바퀴 뒤로 옮깁니다(보이는 모습은 같습니다).
          }
          raf(tick);
        };
        const start = () => {
          if (running) return;
          running = true;
          last = 0;
          raf(tick);
        };
        if (hasIO) {
          new win.IntersectionObserver((entries) => {
            visible = entries[entries.length - 1].isIntersecting;
            if (visible) start();
          }).observe(list);
        }
        start();
      });
    }

    // 영상 자리: data-video에 적힌 파일이 images 폴더에 있으면 자동으로 채웁니다.
    // 파일이 없으면 주황색 안내 문구가 그대로 남습니다.
    doc.querySelectorAll("[data-video]:not(.has-video)").forEach((slot) => {
      if (!slot.dataset.video) return;
      const video = doc.createElement("video");
      video.muted = true;
      video.loop = true;
      video.playsInline = true;
      video.preload = "metadata";
      video.setAttribute("muted", "");
      video.setAttribute("playsinline", "");
      video.setAttribute("aria-hidden", "true");
      video.addEventListener(
        "loadeddata",
        () => {
          slot.prepend(video);
          slot.classList.add("has-video");
          if (reduced) return;
          const playing = video.play();
          if (playing && typeof playing.catch === "function") playing.catch(() => {});
        },
        { once: true }
      );
      video.src = slot.dataset.video;
    });

    // 숫자 올라가는 효과: data-count="8320" 이 화면 가운데쯤 올라오면 0부터 올라갑니다.
    const counters = Array.from(doc.querySelectorAll("[data-count]")).filter((el) => {
      const end = Number(el.dataset.count);
      return el.dataset.count.trim() !== "" && Number.isFinite(end) && end >= 0;
    });
    if (counters.length && !reduced && hasIO) {
      const fmt = (n) => Math.round(n).toLocaleString("ko-KR");
      const run = (el) => {
        const end = Number(el.dataset.count);
        const dur = 4000;
        let t0;
        const step = (t) => {
          if (t0 === undefined) t0 = t;
          const p = Math.min(Math.max((t - t0) / dur, 0), 1);
          el.textContent = fmt(end * (1 - Math.pow(1 - p, 2.2))); // 천천히 올라가다 끝에서 부드럽게 멈춤
          if (p < 1) raf(step);
        };
        raf(step);
      };
      const io = new win.IntersectionObserver(
        (entries) => {
          entries.forEach((e) => {
            if (!e.isIntersecting) return;
            io.unobserve(e.target);
            win.setTimeout(() => run(e.target), 500); // 화면에 자리 잡고 나서 반 박자 뒤에 시작
          });
        },
        { threshold: 1, rootMargin: "0px 0px -30% 0px" } // 숫자가 화면 아래 30%를 지나 올라왔을 때
      );
      counters.forEach((el) => {
        el.textContent = "0";
        io.observe(el);
      });
    }

    /* 서버에서 사이트 정보를 받아 옵니다. 서버가 없거나(파일로 열었을 때) 답이 이상하면 기본값을 그대로 둡니다. */
    function loadSite() {
      if (!online) return Promise.resolve(state);
      const ctrl = typeof win.AbortController === "function" ? new win.AbortController() : null;
      const timer = win.setTimeout(() => ctrl && ctrl.abort(), 4000);
      // fetch 가 그 자리에서 오류를 던지는 환경에서도 화면 준비가 중단되지 않도록 약속 안에서 부릅니다.
      return new Promise((resolve) => {
        resolve(win.fetch("api/site", { cache: "no-store", credentials: "same-origin", signal: ctrl ? ctrl.signal : undefined }));
      })
        .then((res) => {
          if (!res.ok || !/json/i.test(res.headers.get("content-type") || "")) throw new Error("사이트 정보를 받지 못했습니다");
          return res.json();
        })
        .then((raw) => {
          const merged = mergeSite(DEFAULT_SITE, raw);
          state.errors = merged.errors;
          state.online = merged.errors.indexOf("site") === -1;
          applySite(merged.site);
          if (state.online && !merged.errors.length) writeCache(merged.site);
        })
        .catch(() => {
          state.online = false;
          // 서버 답을 받지 못함: 지난번 값이 있으면 그대로 두고, 없으면 기본값을 보여 줍니다.
          if (!cached) applySite(DEFAULT_SITE);
        })
        .then(() => {
          win.clearTimeout(timer);
          return state;
        });
    }

    // 전화·카카오톡 버튼을 누르면 서버에 "어느 페이지에서 눌렀는지"만 알립니다(누가 눌렀는지는 보내지 않음).
    doc.addEventListener("click", (e) => {
      if (!state.online || !e.target || typeof e.target.closest !== "function") return;
      const link = e.target.closest("a[data-phone], a[data-kakao]");
      if (!link) return;
      const type = link.hasAttribute("data-kakao") ? "kakao" : "call";
      if (type === "kakao" ? !state.site.kakao : !/^tel:/.test(link.getAttribute("href") || "")) return;
      const page = rules.pageFromPath(win.location.pathname);
      if (!page) return;
      const body = JSON.stringify({ type: type, page: page });
      try {
        if (win.navigator && typeof win.navigator.sendBeacon === "function") win.navigator.sendBeacon("api/events", body);
        else win.fetch("api/events", { method: "POST", body: body, keepalive: true }).catch(() => {});
      } catch (err) {
        /* 기록은 실패해도 전화 연결에는 영향이 없어야 합니다. */
      }
    });

    const controller = { ready: null, applySite: applySite, state: state };
    win.__dudaController = controller;
    controller.ready = loadSite();
    return controller;
  }

  return { init: init, mergeSite: mergeSite, canDial: canDial, DEFAULT_SITE: DEFAULT_SITE };
});
