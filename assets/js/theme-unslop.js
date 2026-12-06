/* ==========================================================================
   Rudraansh Yatra — Cache-Safe Theme Polish & 2027 Yatra Bulletin Helper
   Ensures 2027 Yatra Bulletin, Discount Modal trigger (4.5s / direct CTA),
   SVG chrome icons, and layout polish even when browsers hold cached v2.2 JS.
   ========================================================================== */
(function () {
  var globeSvg =
    '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<circle cx="12" cy="12" r="10"></circle>' +
    '<line x1="2" y1="12" x2="22" y2="12"></line>' +
    '<path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"></path>' +
    '</svg>';

  var chevronSvg =
    '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<polyline points="6 9 12 15 18 9"></polyline>' +
    '</svg>';

  function openDiscountModalSafe() {
    var modal = document.getElementById('discount-modal');
    if (modal) {
      modal.classList.add('active');
      try {
        sessionStorage.setItem('discountPopupShown', 'true');
      } catch (e) {}
    }
  }

  function inject2027Bulletin() {
    var path = (window.location.pathname || '').toLowerCase();
    if (path.includes('admin') || path.includes('lead-details')) return;

    try {
      if (sessionStorage.getItem('ry2027BulletinDismissed') === '1') return;
    } catch (e) {}

    if (document.getElementById('ry-2027-bulletin')) return;

    var bar = document.createElement('div');
    bar.id = 'ry-2027-bulletin';
    bar.className = 'ry-2027-bulletin';
    bar.setAttribute('role', 'region');
    bar.setAttribute('aria-label', '2027 Yatra Season Bulletin');
    bar.innerHTML =
      '<div class="ry-2027-bulletin-inner">' +
      '  <span class="ry-bulletin-dot" aria-hidden="true"></span>' +
      '  <span class="ry-bulletin-copy ry-bulletin-copy-full"><strong>2027 Yatra Bulletin</strong> — Adi Kailash &amp; Om Parvat registrations open for May–June &amp; Sept–Oct batches</span>' +
      '  <span class="ry-bulletin-copy ry-bulletin-copy-short"><strong>2027 Yatra Open</strong></span>' +
      '  <button type="button" class="ry-bulletin-cta" id="ry-bulletin-offer-btn">Claim 10% Direct Offer &rarr;</button>' +
      '</div>' +
      '<button type="button" class="ry-bulletin-close" id="ry-bulletin-close-btn" aria-label="Dismiss 2027 Yatra Bulletin">&times;</button>';

    document.body.insertBefore(bar, document.body.firstChild);

    var closeBtn = document.getElementById('ry-bulletin-close-btn');
    if (closeBtn) {
      closeBtn.addEventListener('click', function () {
        bar.remove();
        try {
          sessionStorage.setItem('ry2027BulletinDismissed', '1');
        } catch (e) {}
      });
    }
  }

  function bindBulletinOffer() {
    var ctaBtn = document.getElementById('ry-bulletin-offer-btn');
    if (ctaBtn && ctaBtn.dataset.bound !== 'true') {
      ctaBtn.dataset.bound = 'true';
      ctaBtn.addEventListener('click', function (e) {
        e.preventDefault();
        openDiscountModalSafe();
      });
    }
  }

  function scheduleDiscountPopup() {
    if (window.__ryDiscountTimerScheduled) return;
    window.__ryDiscountTimerScheduled = true;
    var path = (window.location.pathname || '').toLowerCase();
    if (path.includes('payment') || path.includes('admin') || path.includes('lead-details')) return;
    try {
      if (sessionStorage.getItem('discountPopupShown') === 'true') return;
    } catch (e) {}

    setTimeout(function () {
      try {
        if (sessionStorage.getItem('discountPopupShown') === 'true') return;
      } catch (e) {}
      var modal = document.getElementById('discount-modal');
      if (modal && !modal.classList.contains('active')) {
        openDiscountModalSafe();
      }
    }, 4500);
  }

  function cleanWebsiteDOM() {
    document.querySelectorAll('.announcement-bar').forEach(function (el) {
      el.remove();
    });
    inject2027Bulletin();
    bindBulletinOffer();

    var navBtn = document.getElementById('custom-trip-btn');
    if (navBtn && navBtn.textContent !== 'Plan Your Trip') {
      navBtn.textContent = 'Plan Your Trip';
    }

    var globeEl = document.querySelector('.lang-selector-btn .lang-globe');
    if (globeEl && !globeEl.querySelector('svg')) globeEl.innerHTML = globeSvg;
    var arrowEl = document.querySelector('.lang-selector-btn .lang-arrow');
    if (arrowEl && !arrowEl.querySelector('svg')) arrowEl.innerHTML = chevronSvg;

    document.querySelectorAll('.review-card .read-more').forEach(function (a) {
      if (a.textContent && a.textContent.trim() === 'Read more..') {
        a.textContent = 'Read full review';
      }
    });

    var cancelEl = document.getElementById('cancellation-policy');
    var ctaEl = document.querySelector('.cta-section, .cta-yatra-banner');
    if (cancelEl && ctaEl && (cancelEl.compareDocumentPosition(ctaEl) & Node.DOCUMENT_POSITION_PRECEDING)) {
      ctaEl.parentNode.insertBefore(cancelEl, ctaEl);
    }

    document.querySelectorAll('.tour-grid > div:last-child .blog-card img, .tour-sidebar img[src*="road-closed"]').forEach(function (img) {
      img.style.height = '148px';
      img.style.objectFit = 'cover';
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () {
      cleanWebsiteDOM();
      scheduleDiscountPopup();
    });
  } else {
    cleanWebsiteDOM();
    scheduleDiscountPopup();
  }
  setTimeout(cleanWebsiteDOM, 300);
  setTimeout(cleanWebsiteDOM, 1200);
})();
