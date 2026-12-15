/**
 * ДоброПринт — Main App JS
 * GSAP animations, navigation, utilities
 */

(function () {
  'use strict';

  // ── Navigation ──
  const header = document.getElementById('header');
  const navToggle = document.getElementById('navToggle');
  const navList = document.getElementById('navList');

  // Scroll → frosted header
  let lastScroll = 0;
  function onScroll() {
    const y = window.scrollY;
    header.classList.toggle('header--scrolled', y > 60);
    lastScroll = y;
  }
  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();

  // Mobile menu
  if (navToggle && navList) {
    navToggle.addEventListener('click', () => {
      const open = navList.classList.toggle('nav__list--open');
      navToggle.classList.toggle('nav__toggle--open', open);
      navToggle.setAttribute('aria-expanded', open);
      document.body.style.overflow = open ? 'hidden' : '';
    });

    navList.querySelectorAll('.nav__link').forEach(link => {
      link.addEventListener('click', () => {
        navList.classList.remove('nav__list--open');
        navToggle.classList.remove('nav__toggle--open');
        navToggle.setAttribute('aria-expanded', 'false');
        document.body.style.overflow = '';
      });
    });
  }

  // ── GSAP Animations ──
  if (typeof gsap === 'undefined') return;

  gsap.registerPlugin(ScrollTrigger);

  // ── Pause video & animations when sections are off-screen ──
  document.querySelectorAll('video[data-lazy-video]').forEach(function(video) {
    ScrollTrigger.create({
      trigger: video.closest('.section') || video,
      start: 'top bottom',
      end: 'bottom top',
      onEnter: function() { video.play(); },
      onLeave: function() { video.pause(); },
      onEnterBack: function() { video.play(); },
      onLeaveBack: function() { video.pause(); },
    });
  });

  // Pause CSS animations on sections when not visible
  document.querySelectorAll('.section, .hero').forEach(section => {
    ScrollTrigger.create({
      trigger: section,
      start: 'top bottom',
      end: 'bottom top',
      toggleClass: { targets: section, className: 'is-visible' },
    });
  });

  // ── Mascot with fun facts ──
  // ── Mascot — auto bounce with facts ──
  const mascot = document.getElementById('mascot');
  if (mascot) {
    const textEl = document.getElementById('mascotText');

    const facts = [
      '<strong>DTF моложе TikTok!</strong> Технологии всего ~4 года, а она уже захватила рынок печати на ткани.',
      '<strong>Светится в клубе!</strong> Есть флуоресцентные DTF-чернила — принт реально светится под ультрафиолетом.',
      '<strong>100 стирок — не предел.</strong> DTF-принт крепче ваших носков. Серьёзно.',
      '<strong>15 секунд — и готово.</strong> Приложил плёнку, нажал термопресс, досчитал до 15.',
      '<strong>Печатаем на ботинках.</strong> Кожа, замша, флис, кепки — если выдерживает 160°C, DTF напечатает.',
      '<strong>Белый — суперсила DTF.</strong> Белые чернила как подложка = яркий принт на чёрной ткани.',
      '<strong>Принт тянется!</strong> DTF-плёнка эластичная. Ни одной трещинки при растяжении.',
    ];

    var factIdx = 0;
    var SHOW_TIME = 5500;
    var HIDE_TIME = 8000;

    function showMascot() {
      textEl.innerHTML = facts[factIdx];
      factIdx = (factIdx + 1) % facts.length;
      mascot.classList.add('is-visible');
      setTimeout(hideMascot, SHOW_TIME);
    }

    function hideMascot() {
      mascot.classList.remove('is-visible');
      setTimeout(showMascot, HIDE_TIME);
    }

    // Start after 5 seconds
    setTimeout(showMascot, 5000);
  }

  // ── Yandex Metrika: auto goals ──
  if (typeof ymGoal === 'function') {
    // Scroll depth goals
    var scrollFired = {};
    window.addEventListener('scroll', function() {
      var pct = Math.round(100 * window.scrollY / (document.body.scrollHeight - window.innerHeight));
      [25, 50, 75, 100].forEach(function(depth) {
        if (pct >= depth && !scrollFired[depth]) {
          scrollFired[depth] = true;
          ymGoal('scroll_' + depth);
        }
      });
    }, { passive: true });

    // Time on site goals
    [30, 60, 120, 300].forEach(function(sec) {
      setTimeout(function() { ymGoal('time_' + sec + 's'); }, sec * 1000);
    });

    // Page view goal
    ymGoal('pageview_' + (document.body.dataset.page || 'unknown'));
  }
})();
