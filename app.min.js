// Rudraansh Yatra Global Scripts - app.js

// Enable smooth scrolling via JS (safer than CSS scroll-behavior which can block rendering)
if (window.matchMedia('(prefers-reduced-motion: no-preference)').matches) {
    document.documentElement.style.scrollBehavior = 'smooth';
}

document.addEventListener('DOMContentLoaded', () => {

    // Global Image Protection (Disables right-click and drag-to-save on all images)
    document.addEventListener('contextmenu', (e) => {
        if (e.target.tagName === 'IMG') {
            e.preventDefault();
        }
    });
    document.addEventListener('dragstart', (e) => {
        if (e.target.tagName === 'IMG') {
            e.preventDefault();
        }
    });

    // 0. Deferred Hero Background Video Loading (Core Web Vitals LCP Optimization)
    // Works with both data-src lazy pattern and direct src pattern
    const initHeroVideo = () => {
        if (window.innerWidth <= 768) return; // Skip background video on mobile for fast LCP & data saving
        const video = document.querySelector('.hero-video-bg video');
        if (!video) return;
        // Handle data-src lazy pattern
        const source = video.querySelector('source[data-src]');
        if (source && !source.src) {
            source.src = source.getAttribute('data-src');
            video.load();
            const playPromise = video.play();
            if (playPromise !== undefined) {
                playPromise.catch(() => {});
            }
        }
        // If already initialized (direct src via inline script), just ensure it plays
        if (!source && video.paused && video.src) {
            video.play().catch(() => {});
        }
    };

    if ('requestIdleCallback' in window) {
        requestIdleCallback(() => setTimeout(initHeroVideo, 800));
    } else {
        setTimeout(initHeroVideo, 1200);
    }

    // 1. Sticky Header on Scroll
    const header = document.querySelector('header');
    if (header) {
        window.addEventListener('scroll', () => {
            if (window.scrollY > 50) {
                header.classList.add('scrolled');
            } else {
                header.classList.remove('scrolled');
            }
        });
    }

    // 1.5 Automatic Responsive Table Containment Failsafe
    // Ensures any unwrapped <table> inside articles/blogs is wrapped in .ry-table-responsive-wrap with scroll hint
    const initResponsiveTables = () => {
        const tables = document.querySelectorAll('article table, .blog-body table, .blog-detail-body table, .blog-container table, main table');
        tables.forEach((tbl) => {
            if (!tbl.closest('.ry-table-responsive-wrap, .ry-table-wrap, .ry-schedule-table-wrap, .ry-distance-table-wrap, .ry-altitude-table-wrap, .ry-pth-table-wrap, .ry-5t-table-wrap')) {
                const wrap = document.createElement('div');
                wrap.className = 'ry-table-responsive-wrap';
                const hint = document.createElement('div');
                hint.className = 'ry-table-scroll-hint';
                hint.innerHTML = '<i class="fa-solid fa-arrows-left-right"></i> Swipe horizontally to view full table';
                tbl.parentNode.insertBefore(wrap, tbl);
                wrap.appendChild(hint);
                wrap.appendChild(tbl);
            }
        });
    };
    initResponsiveTables();

    // 2. Shared Navigation: Active Route Sync, Mobile Drawer & Mobile Dropdowns
    const initSharedNavActive = () => {
        const navLinks = document.querySelectorAll('header nav .nav-menu a.nav-link, header nav .nav-menu .dropdown-menu a, header .nav-menu a.nav-link, header .nav-menu .dropdown-menu a');
        if (!navLinks.length) return;
        let currentPath = (window.location.pathname || '/').toLowerCase().replace(/\.html$/, '');
        if (currentPath.length > 1 && currentPath.endsWith('/')) currentPath = currentPath.slice(0, -1);
        if (!currentPath) currentPath = '/';
        const isBlogPost = currentPath === '/blog' || currentPath.startsWith('/blog/');

        navLinks.forEach((link) => link.classList.remove('active'));
        navLinks.forEach((link) => {
            const rawHref = link.getAttribute('href') || '';
            if (!rawHref || rawHref.startsWith('#') || rawHref.startsWith('javascript:')) return;
            let linkPath = rawHref;
            try {
                linkPath = new URL(rawHref, window.location.origin).pathname.toLowerCase().replace(/\.html$/, '');
            } catch (e) {}
            if (linkPath.length > 1 && linkPath.endsWith('/')) linkPath = linkPath.slice(0, -1);
            if (!linkPath) linkPath = '/';

            const matched = (isBlogPost && linkPath === '/blogs') || (!isBlogPost && linkPath === currentPath);
            if (matched) {
                link.classList.add('active');
                const parentSub = link.closest('.has-submenu');
                if (parentSub) {
                    const subTrigger = parentSub.querySelector(':scope > a');
                    if (subTrigger) subTrigger.classList.add('active');
                }
                const parentDropdown = link.closest('.dropdown');
                if (parentDropdown) {
                    const ddTrigger = parentDropdown.querySelector(':scope > .nav-link');
                    if (ddTrigger) ddTrigger.classList.add('active');
                }
            }
        });
    };
    initSharedNavActive();

    const menuToggle = document.querySelector('.menu-toggle');
    const navMenu = document.querySelector('.nav-menu');

    const closeMobileMenu = () => {
        if (!navMenu || !navMenu.classList.contains('active')) return;
        navMenu.classList.remove('active');
        document.body.classList.remove('menu-open');
        if (menuToggle) {
            menuToggle.setAttribute('aria-expanded', 'false');
            const spans = menuToggle.querySelectorAll('span');
            if (spans.length >= 3) {
                spans[0].style.transform = 'none';
                spans[1].style.opacity = '1';
                spans[2].style.transform = 'none';
            }
        }
    };

    if (menuToggle && navMenu) {
        menuToggle.addEventListener('click', (e) => {
            e.stopPropagation();
            const isOpen = navMenu.classList.toggle('active');
            document.body.classList.toggle('menu-open', isOpen);
            menuToggle.setAttribute('aria-expanded', String(isOpen));

            const spans = menuToggle.querySelectorAll('span');
            if (spans.length >= 3) {
                if (isOpen) {
                    spans[0].style.transform = 'rotate(45deg) translate(6px, 6px)';
                    spans[1].style.opacity = '0';
                    spans[2].style.transform = 'rotate(-45deg) translate(6px, -6px)';
                } else {
                    spans[0].style.transform = 'none';
                    spans[1].style.opacity = '1';
                    spans[2].style.transform = 'none';
                }
            }
        });
    }

    // Dismiss mobile navigation on clicking outside the drawer or pressing Escape
    document.addEventListener('click', (e) => {
        if (navMenu && navMenu.classList.contains('active')) {
            if (!navMenu.contains(e.target) && (!menuToggle || !menuToggle.contains(e.target))) {
                closeMobileMenu();
            }
        }
    });
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') closeMobileMenu();
    });

    // Mobile & Desktop Dropdowns + Mobile Drawer Submenus
    document.querySelectorAll('.nav-menu .dropdown > a, .nav-menu .dropdown > button').forEach(trigger => {
        trigger.addEventListener('click', (e) => {
            const parent = trigger.closest('.dropdown');
            if (!parent) return;
            if (window.innerWidth <= 992) {
                e.preventDefault();
                e.stopPropagation();
                const isActive = parent.classList.contains('active');
                document.querySelectorAll('.nav-menu .dropdown').forEach(d => {
                    d.classList.remove('active');
                    const t = d.querySelector(':scope > a, :scope > button');
                    if (t) t.setAttribute('aria-expanded', 'false');
                });
                if (!isActive) {
                    parent.classList.add('active');
                    trigger.setAttribute('aria-expanded', 'true');
                }
                return;
            }
            if (trigger.tagName.toLowerCase() === 'button') {
                e.preventDefault();
                e.stopPropagation();
                const isOpen = parent.classList.toggle('open');
                document.querySelectorAll('.nav-menu .dropdown').forEach(d => {
                    if (d !== parent) {
                        d.classList.remove('open');
                        const t = d.querySelector(':scope > button');
                        if (t) t.setAttribute('aria-expanded', 'false');
                    }
                });
                trigger.setAttribute('aria-expanded', String(isOpen));
            }
        });
    });

    document.addEventListener('click', (e) => {
        if (!e.target.closest('.nav-menu .dropdown')) {
            document.querySelectorAll('.nav-menu .dropdown.open').forEach(d => {
                d.classList.remove('open');
                const t = d.querySelector(':scope > button');
                if (t) t.setAttribute('aria-expanded', 'false');
            });
        }
    });

    // Mobile: has-submenu accordion toggle (supports tapping parent category without accidental navigation)
    document.querySelectorAll('.nav-menu .has-submenu > a').forEach(trigger => {
        trigger.setAttribute('aria-expanded', 'false');
        trigger.addEventListener('click', (e) => {
            if (window.innerWidth <= 992) {
                e.preventDefault();
                e.stopPropagation();
                const parent = trigger.closest('.has-submenu');
                if (parent) {
                    const isOpen = parent.classList.toggle('active');
                    trigger.setAttribute('aria-expanded', String(isOpen));
                }
            }
        });
    });

    // 3. Tab Navigation (Overview, Itinerary, Permits, etc.) with URL hash activation
    const tabButtons = document.querySelectorAll('.tab-btn');
    const tabContents = document.querySelectorAll('.tab-content');

    if (tabButtons.length > 0 && tabContents.length > 0) {
        const activateSharedTab = (targetTab) => {
            const targetContent = document.getElementById(targetTab);
            if (!targetContent) return false;

            tabButtons.forEach(b => {
                const isMatch = b.getAttribute('data-tab') === targetTab;
                b.classList.toggle('active', isMatch);
                b.setAttribute('aria-selected', isMatch ? 'true' : 'false');
            });
            tabContents.forEach(c => {
                c.classList.toggle('active', c.id === targetTab);
            });
            targetContent.querySelectorAll('.faq-item.active .faq-answer, .faq-item.open .faq-answer').forEach(ans => {
                ans.style.maxHeight = (ans.scrollHeight > 0 ? ans.scrollHeight : 500) + 'px';
            });
            return true;
        };

        tabButtons.forEach(btn => {
            btn.addEventListener('click', () => {
                const targetTab = btn.getAttribute('data-tab');
                if (activateSharedTab(targetTab) && window.history && window.history.replaceState) {
                    window.history.replaceState(null, '', '#' + targetTab);
                }
            });
        });

        const syncSharedTabFromHash = () => {
            const hashId = (window.location.hash || '').replace(/^#/, '');
            if (hashId && hashId.startsWith('tab-')) {
                activateSharedTab(hashId);
            }
        };

        syncSharedTabFromHash();
        window.addEventListener('hashchange', syncSharedTabFromHash);
    }

    // 4. Accordion Timelines (Day-wise Itineraries)
    const timelineHeaders = document.querySelectorAll('.timeline-header');

    if (timelineHeaders.length > 0) {
        timelineHeaders.forEach(header => {
            header.addEventListener('click', () => {
                const parent = header.parentElement;
                const body = parent.querySelector('.timeline-body');

                // Toggle active class
                parent.classList.toggle('active');

                if (parent.classList.contains('active')) {
                    body.style.maxHeight = body.scrollHeight + 'px';
                } else {
                    body.style.maxHeight = '0px';
                }
            });
        });

        // Auto-expand first day on page load
        const firstTimelineItem = document.querySelector('.timeline-item');
        if (firstTimelineItem) {
            firstTimelineItem.classList.add('active');
            const firstBody = firstTimelineItem.querySelector('.timeline-body');
            if (firstBody) {
                firstBody.style.maxHeight = firstBody.scrollHeight + 'px';
            }
        }
    }

    // 5. Sidebar Booking Form Submit (Direct Tour page to WhatsApp and DB)
    const inquiryForms = document.querySelectorAll('.inquiry-form');

    inquiryForms.forEach(form => {
        form.addEventListener('submit', async (e) => {
            e.preventDefault();

            if (form.dataset.submitting === 'true') return;
            form.dataset.submitting = 'true';

            const submitBtn = form.querySelector('button[type="submit"]');
            if (submitBtn) submitBtn.disabled = true;

            try {
                const packageNameBase = form.getAttribute('data-package') || 'General Inquiry';
                const pickupElement = form.querySelector('[name="pickup"]');
                const packageName = pickupElement ? `${packageNameBase} (${pickupElement.value})` : packageNameBase;
                
                const nameInput = form.querySelector('[name="name"]');
                const phoneInput = form.querySelector('[name="phone"]');
                const dateInput = form.querySelector('[name="date"]');
                const travelersInput = form.querySelector('[name="travelers"]');
                const messageInput = form.querySelector('[name="message"]');

                const name = nameInput ? nameInput.value.trim() : '';
                const phone = phoneInput ? phoneInput.value.trim() : '';
                const date = dateInput ? dateInput.value : '';
                const travelers = travelersInput ? travelersInput.value : '1';
                const message = messageInput ? messageInput.value.trim() : '';

                const data = {
                    packageName,
                    name,
                    phone,
                    date,
                    travelers,
                    message
                };

                showToast('Saving booking details...', 'info');
                await saveBookingInquiry(data);

                // Build text template for WhatsApp
                let text = `*Rudraansh Yatra - Booking Inquiry*\n\n`;
                text += `*Package:* ${packageName}\n`;
                text += `*Name:* ${name}\n`;
                text += `*Phone:* ${phone}\n`;
                if (date) text += `*Preferred Date:* ${date}\n`;
                if (travelers) text += `*No. of Travelers:* ${travelers}\n`;
                if (message) {
                    text += `*Special Notes:* ${message}\n`;
                }
                text += `\n_Please guide me regarding biometrics, permits, and payment schedules. Thank you!_`;

                const encodedText = encodeURIComponent(text);
                const whatsappUrl = `https://wa.me/917617617651?text=${encodedText}`;
                window.open(whatsappUrl, '_blank');
                showToast('Opening WhatsApp to send booking details!', 'success');
                form.reset();
            } finally {
                setTimeout(() => {
                    delete form.dataset.submitting;
                    if (submitBtn) submitBtn.disabled = false;
                }, 2000);
            }
        });
    });

    // 6. Homepage Hero Quick Planner Form (Interactive Multi-step Wizard)
    const heroPlannerWizard = document.getElementById('hero-planner-wizard');
    if (heroPlannerWizard) {
        let currentStep = 1;
        let selectedDestination = '';
        let selectedMonth = 'Flexible';
        const selectedPreferences = [];
        let travelersCount = 1;
        let selectedPace = 'Standard';

        // Elements
        const steps = document.querySelectorAll('.wizard-progress-step');
        const panes = document.querySelectorAll('.wizard-step-pane');
        const progressFill = document.getElementById('wizard-progress-fill');
        const btnPrev = document.getElementById('btn-wizard-prev');
        const btnNext = document.getElementById('btn-wizard-next');
        const btnSubmit = document.getElementById('btn-wizard-submit');
        const summarySelection = document.getElementById('wizard-summary-selection');
        const summaryMeta = document.getElementById('wizard-summary-meta');
        const discountBadge = document.getElementById('wizard-discount-badge');

        const destCards = document.querySelectorAll('.dest-select-card');
        const monthBtns = document.querySelectorAll('.month-pill-btn');
        const prefCards = document.querySelectorAll('.preference-checkbox-card');
        const durationBtns = document.querySelectorAll('.duration-pill-btn');

        const travelerVal = document.getElementById('traveler-val');
        const btnTravelerMinus = document.getElementById('btn-traveler-minus');
        const btnTravelerPlus = document.getElementById('btn-traveler-plus');

        // Initial Summary Update
        updateSummary();

        // 1. Destination Selection
        destCards.forEach(card => {
            card.addEventListener('click', () => {
                destCards.forEach(c => c.classList.remove('selected'));
                card.classList.add('selected');
                selectedDestination = card.getAttribute('data-value');
                updateSummary();
                
                // Auto-advance with small delay for better feedback
                setTimeout(() => {
                    if (currentStep === 1) {
                        goToStep(2);
                    }
                }, 350);
            });
        });

        // 2. Month Selection
        monthBtns.forEach(btn => {
            btn.addEventListener('click', () => {
                monthBtns.forEach(b => b.classList.remove('selected'));
                btn.classList.add('selected');
                selectedMonth = btn.getAttribute('data-value');
                updateSummary();
            });
        });

        // 3. Preference Selection
        prefCards.forEach(card => {
            card.addEventListener('click', () => {
                const val = card.getAttribute('data-value');
                const idx = selectedPreferences.indexOf(val);
                if (idx > -1) {
                    selectedPreferences.splice(idx, 1);
                    card.classList.remove('checked');
                } else {
                    selectedPreferences.push(val);
                    card.classList.add('checked');
                }
                updateSummary();
            });
        });

        // 4. Traveler Counter
        if (btnTravelerMinus && btnTravelerPlus && travelerVal) {
            btnTravelerMinus.addEventListener('click', () => {
                if (travelersCount > 1) {
                    travelersCount--;
                    travelerVal.innerText = travelersCount;
                    updateSummary();
                }
            });
            btnTravelerPlus.addEventListener('click', () => {
                if (travelersCount < 50) {
                    travelersCount++;
                    travelerVal.innerText = travelersCount;
                    updateSummary();
                }
            });
        }

        // 5. Pace Duration
        durationBtns.forEach(btn => {
            btn.addEventListener('click', () => {
                durationBtns.forEach(b => b.classList.remove('selected'));
                btn.classList.add('selected');
                selectedPace = btn.getAttribute('data-value');
                updateSummary();
            });
        });

        // Step Navigation Logic
        btnNext.addEventListener('click', () => {
            if (currentStep === 1 && !selectedDestination) {
                showToast('Please select a destination to continue.', 'error');
                return;
            }
            if (currentStep < 4) {
                goToStep(currentStep + 1);
            }
        });

        btnPrev.addEventListener('click', () => {
            if (currentStep > 1) {
                goToStep(currentStep - 1);
            }
        });

        // Step indicators click (only allow going to steps already unlocked/visited)
        steps.forEach(step => {
            step.addEventListener('click', () => {
                const targetStep = parseInt(step.getAttribute('data-step'));
                if (targetStep === 1 || (targetStep === 2 && selectedDestination) || (targetStep > 2 && selectedDestination && currentStep >= targetStep - 1)) {
                    goToStep(targetStep);
                }
            });
        });

        function goToStep(stepNum) {
            panes.forEach(pane => pane.classList.remove('active'));
            steps.forEach(step => step.classList.remove('active', 'completed'));

            currentStep = stepNum;

            // Highlight progress line fill
            const fillPercent = ((currentStep - 1) / 3) * 100;
            progressFill.style.width = fillPercent + '%';

            // Show active pane
            const activePane = document.getElementById(`step-pane-${currentStep}`);
            const summaryEl = document.getElementById('wizard-summary-bar-el');
            if (summaryEl && (currentStep > 1 || selectedDestination)) {
                summaryEl.style.display = 'flex';
                summaryEl.style.opacity = '1';
            }
            if (activePane) activePane.classList.add('active');

            // Update steps indicator state
            steps.forEach(step => {
                const sVal = parseInt(step.getAttribute('data-step'));
                if (sVal === currentStep) {
                    step.classList.add('active');
                } else if (sVal < currentStep) {
                    step.classList.add('completed');
                }
            });

            // Toggle buttons visibility
            if (currentStep === 1) {
                btnPrev.style.visibility = 'hidden';
            } else {
                btnPrev.style.visibility = 'visible';
            }

            if (currentStep === 4) {
                btnNext.style.display = 'none';
                btnSubmit.style.display = 'inline-flex';
            } else {
                btnNext.style.display = 'inline-flex';
                btnSubmit.style.display = 'none';
            }
        }

        function calculateDiscount(count) {
            if (count >= 8) return 10;
            if (count >= 5) return 5;
            if (count >= 3) return 3;
            return 0;
        }

        function updateSummary() {
            if (summarySelection) {
                summarySelection.innerText = selectedDestination ? `Destination: ${selectedDestination}` : 'Destination: Not Selected';
            }
            if (summaryMeta) {
                const prefStr = selectedPreferences.length > 0 ? ` | Prefs: ${selectedPreferences.join(', ')}` : '';
                summaryMeta.innerText = `Pace: ${selectedPace} | Month: ${selectedMonth} | Group: ${travelersCount} traveler${travelersCount > 1 ? 's' : ''}${prefStr}`;
            }

            const discount = calculateDiscount(travelersCount);
            if (discountBadge) {
                discountBadge.innerText = `${discount}%`;
                if (discount > 0) {
                    discountBadge.style.color = '#ffffff';
                    discountBadge.style.background = 'var(--color-gold)';
                } else {
                    discountBadge.style.color = 'var(--color-text-secondary)';
                    discountBadge.style.background = 'rgba(10, 25, 47, 0.05)';
                    discountBadge.style.boxShadow = 'none';
                }
            }
        }

        // Form Submit
        heroPlannerWizard.addEventListener('submit', async (e) => {
            e.preventDefault();

            const name = document.getElementById('wizard-name').value.trim();
            const phone = document.getElementById('wizard-phone').value.trim();
            const email = document.getElementById('wizard-email').value.trim();

            if (!name || !phone) {
                showToast('Please enter your Name and WhatsApp number.', 'error');
                return;
            }

            // Estimate base days
            let baseDays = 6;
            if (selectedDestination.includes('Mt. Kailash')) baseDays = 13;
            else if (selectedDestination.includes('Darma')) baseDays = 5;
            else if (selectedDestination.includes('Khaliya')) baseDays = 4;

            const requestData = {
                name,
                phone,
                email,
                destination: selectedDestination,
                month: selectedMonth,
                travelers: travelersCount,
                pace: selectedPace,
                preferences: selectedPreferences.length > 0 ? selectedPreferences.join(', ') : 'None',
                discount: calculateDiscount(travelersCount) + '%',
                days: baseDays
            };

            showToast('Saving your trip request...', 'info');

            // Save to database custom_requests
            await saveWizardRequest(requestData);

            // Trigger WhatsApp
            let text = `🏔️ *Rudraansh Yatra - Trip Planner Request* 🏔️\n`;
            text += `-----------------------------------------\n`;
            text += `👤 *Name:* ${requestData.name}\n`;
            text += `📞 *Phone:* ${requestData.phone}\n`;
            if (requestData.email) text += `📧 *Email:* ${requestData.email}\n`;
            text += `\n`;
            text += `📍 *Destination:* ${requestData.destination}\n`;
            text += `📅 *Travel Month:* ${requestData.month}\n`;
            text += `👥 *Group Size:* ${requestData.travelers} Traveler${requestData.travelers > 1 ? 's' : ''}\n`;
            text += `🏃‍♂️ *Itinerary Pace:* ${requestData.pace} Pace\n`;
            text += `✨ *Preferences:* ${requestData.preferences}\n`;
            text += `🎁 *Estimated Savings:* ${requestData.discount} Off\n`;
            text += `-----------------------------------------\n`;
            text += `_Please guide me with the itinerary and direct booking process from Pithoragarh. Thank you!_`;

            const encodedText = encodeURIComponent(text);
            const waUrl = `https://wa.me/917617617651?text=${encodedText}`;
            window.open(waUrl, '_blank');

            showToast('Opening WhatsApp with your customized planner details!', 'success');

            // Reset Form and Step
            heroPlannerWizard.reset();
            destCards.forEach(c => c.classList.remove('selected'));
            monthBtns.forEach(b => b.classList.remove('selected'));
            prefCards.forEach(c => c.classList.remove('checked'));
            durationBtns.forEach((b, i) => {
                if (i === 0) b.classList.add('selected');
                else b.classList.remove('selected');
            });
            
            selectedDestination = '';
            selectedMonth = 'Flexible';
            selectedPreferences.length = 0;
            travelersCount = 1;
            selectedPace = 'Standard';
            
            if (travelerVal) travelerVal.innerText = '1';
            
            updateSummary();
            goToStep(1);
        });
    }

    // Save wizard details via backend API (replaces undefined supabaseClient reference)
    async function saveWizardRequest(data) {
        try {
            const resp = await fetch('/api/custom-requests', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    name: data.name,
                    email: data.email || '',
                    phone: data.phone || '',
                    destination: data.destination,
                    days: data.days,
                    requests: `Travel Month: ${data.month} | Group Size: ${data.travelers} | Pace: ${data.pace} | Preferences: ${data.preferences} | Est Savings: ${data.discount}`
                })
            });
            if (resp.ok) {
                console.log('Wizard request saved to database.');
            }
        } catch (e) {
            console.error('Database save error:', e);
        }
    }

    // 7. Book Your Trip triggers are wired by initializeDiscountPopup() to the single shared discount modal

    // 8. Add Calm Dismissible 2027 Yatra Bulletin Banner
    (function inject2027Bulletin() {
        const curPath = (window.location.pathname || '').toLowerCase();
        if (curPath.includes('admin') || curPath.includes('lead-details')) return;
        let dismissed = false;
        try { dismissed = sessionStorage.getItem('ry2027BulletinDismissed') === '1'; } catch (e) {}
        if (dismissed || document.getElementById('ry-2027-bulletin')) return;

        const bar = document.createElement('div');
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

        const closeBtn = document.getElementById('ry-bulletin-close-btn');
        if (closeBtn) {
            closeBtn.addEventListener('click', () => {
                bar.remove();
                try { sessionStorage.setItem('ry2027BulletinDismissed', '1'); } catch (e) {}
            });
        }
    })();

    // 9. Load Dynamic Shared Discount Modal
    injectDialogs();
    initializeDiscountPopup();

    // 10. Editorial Layout Polish (section order & sidebar portrait image framing)
    const cancelEl = document.getElementById('cancellation-policy');
    const ctaEl = document.querySelector('.cta-section, .cta-yatra-banner');
    if (cancelEl && ctaEl && (cancelEl.compareDocumentPosition(ctaEl) & Node.DOCUMENT_POSITION_PRECEDING)) {
        ctaEl.parentNode.insertBefore(cancelEl, ctaEl);
    }
    document.querySelectorAll('.tour-grid > div:last-child .blog-card img, .tour-sidebar img[src*="road-closed"]').forEach((img) => {
        img.style.height = '148px';
        img.style.objectFit = 'cover';
    });




// ── BACKEND API CALLS ──
async function saveBookingInquiry(data) {
    try {
        const response = await fetch('/api/bookings', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                packageName: data.packageName,
                name: data.name,
                phone: data.phone,
                date: data.date,
                travelers: data.travelers,
                message: data.message
            })
        });
        if (response.ok) {
            console.log('Booking inquiry saved to database.');
        } else {
            console.error('Failed to save booking inquiry.');
        }
    } catch (e) {
        console.error('Database save error:', e);
    }
}

function computeEmailWhatsAppDiscount(emailVal, phoneVal) {
    const email = (emailVal || '').trim();
    const phone = (phoneVal || '').trim();
    const hasEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
    const hasPhone = phone.replace(/\D/g, '').length >= 10;
    return {
        hasEmail,
        hasPhone,
        total: (hasEmail ? 5 : 0) + (hasPhone ? 5 : 0)
    };
}

// ── TOAST MESSAGES ──
function showToast(message, type = 'info') {
    let container = document.getElementById('toast-container');
    if (!container) {
        container = document.createElement('div');
        container.id = 'toast-container';
        container.style.position = 'fixed';
        container.style.bottom = '30px';
        container.style.right = '30px';
        container.style.zIndex = '99999';
        container.style.display = 'flex';
        container.style.flexDirection = 'column';
        container.style.gap = '10px';
        document.body.appendChild(container);
    }

    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    toast.style.background = '#1e293b';
    toast.style.borderLeft = `4px solid ${type === 'success' ? '#22c55e' : type === 'error' ? '#ef4444' : '#3b82f6'}`;
    toast.style.borderTop = '1px solid rgba(255, 255, 255, 0.1)';
    toast.style.borderRight = '1px solid rgba(255, 255, 255, 0.1)';
    toast.style.borderBottom = '1px solid rgba(255, 255, 255, 0.1)';
    toast.style.padding = '16px 24px';
    toast.style.borderRadius = 'var(--border-radius-sm, 4px)';
    toast.style.color = '#ffffff';
    toast.style.fontSize = '14px';
    toast.style.minWidth = '280px';
    toast.style.boxShadow = '0 10px 30px rgba(0,0,0,0.3)';
    toast.style.transform = 'translateX(120%)';
    toast.style.transition = 'transform 0.3s ease';
    toast.innerText = message;

    container.appendChild(toast);

    setTimeout(() => {
        toast.style.transform = 'translateX(0)';
    }, 10);

    setTimeout(() => {
        toast.style.transform = 'translateX(120%)';
        setTimeout(() => toast.remove(), 300);
    }, 4000);
}

// ── SINGLE SHARED DISCOUNT MODAL INJECTION ──
function injectDialogs() {
    // Remove any legacy duplicate modal element if present
    document.querySelectorAll('#custom-trip-modal').forEach((legacyEl) => legacyEl.remove());
    if (document.getElementById('discount-modal')) return;

    const discountPopupHtml = `
        <div class="modal-overlay" id="discount-modal" role="dialog" aria-modal="true" aria-labelledby="dmo-modal-title">
            <div class="discount-modal-box" id="discount-modal-inner">
                <div class="dmo-top-bar"></div>

                <button type="button" class="dmo-close-btn" id="discount-close-btn" aria-label="Close">
                    <svg width="18" height="18" viewBox="0 0 18 18" fill="none"><path d="M1 1L17 17M17 1L1 17" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
                </button>

                <div class="dmo-urgency-strip">
                    <span class="dmo-urgency-dot"></span>
                    Limited Yatra Offer &mdash; 5% Email + 5% WhatsApp Direct Discount!
                </div>

                <div class="dmo-header">
                    <div class="dmo-badge">DIRECT OPERATOR OFFER</div>
                    <div class="dmo-discount-pill">
                        <span class="dmo-discount-num">10%</span>
                        <span class="dmo-discount-off">OFF</span>
                    </div>
                    <h2 class="dmo-title" id="dmo-modal-title">Unlock Special Yatra Discount <br><span>For Your Kumaon Adventure</span></h2>
                    <p class="dmo-subtitle">Share your details below to unlock 5% via Email + 5% via WhatsApp and receive your verified coupon code upon submission.</p>
                </div>

                <div class="dmo-split-status" id="discount-split-status">
                    <span class="dmo-split-breakdown">Split: <strong>5% Email</strong> + <strong>5% WhatsApp</strong></span>
                    <span class="dmo-live-pct" id="discount-live-pct">0% OFF</span>
                </div>

                <form id="discount-form" class="dmo-form" autocomplete="off" novalidate>
                    <div class="dmo-fields-grid">
                        <div class="dmo-field">
                            <label class="dmo-label" for="discount-name">
                                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>
                                Full Name
                            </label>
                            <input type="text" id="discount-name" class="dmo-input" placeholder="e.g. Ramesh Dev" required autocomplete="off">
                        </div>
                        <div class="dmo-field">
                            <label class="dmo-label" for="discount-phone">
                                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07A19.5 19.5 0 0 1 4.69 12a19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 3.6 1.19h3a2 2 0 0 1 2 1.72c.127.96.361 1.903.7 2.81a2 2 0 0 1-.45 2.11L7.91 8.79a16 16 0 0 0 6.29 6.29l.96-.96a2 2 0 0 1 2.11-.45c.907.339 1.85.573 2.81.7A2 2 0 0 1 22 16.92z"/></svg>
                                WhatsApp / Phone <span class="dmo-bonus-tag">+5% Off</span>
                            </label>
                            <input type="tel" id="discount-phone" class="dmo-input" placeholder="e.g. +91 9876543210" aria-describedby="discount-split-status" autocomplete="off">
                        </div>
                        <div class="dmo-field dmo-field--full">
                            <label class="dmo-label" for="discount-email">
                                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"/><polyline points="22,6 12,13 2,6"/></svg>
                                Email Address <span class="dmo-bonus-tag">+5% Off</span>
                            </label>
                            <input type="email" id="discount-email" class="dmo-input" placeholder="e.g. ramesh@example.com" aria-describedby="discount-split-status" autocomplete="off">
                        </div>
                        <div class="dmo-field">
                            <label class="dmo-label" for="discount-travelers">
                                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>
                                No. of Travellers
                            </label>
                            <input type="number" id="discount-travelers" class="dmo-input" min="1" max="100" value="1" placeholder="e.g. 4" required autocomplete="off">
                        </div>
                        <div class="dmo-field">
                            <label class="dmo-label" for="discount-destination">
                                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/></svg>
                                Trip Destination
                            </label>
                            <select id="discount-destination" class="dmo-input dmo-select" required>
                                <option value="" disabled selected>Select destination</option>
                                <option value="Adi Kailash &amp; Om Parvat Yatra">Adi Kailash &amp; Om Parvat Yatra</option>
                                <option value="Adi Kailash with Patal Bhuvaneshwar">Adi Kailash with Patal Bhuvaneshwar</option>
                                <option value="Khaliya Top Trek">Khaliya Top Trek</option>
                                <option value="Mt. Kailash Yatra">Mt. Kailash Yatra</option>
                                <option value="Darma Valley Exploration">Darma Valley Exploration</option>
                                <option value="Custom / Multiple Valleys">Custom / Multiple Valleys</option>
                            </select>
                        </div>
                    </div>
                    <p id="discount-form-error" role="alert" style="display: none; margin: 0 0 12px; padding: 9px 12px; border-radius: 6px; background: #fef2f2; border: 1px solid #fecaca; color: #991b1b; font-size: 13px; font-weight: 500; text-align: left;"></p>
                    <button type="submit" id="discount-submit-btn" class="dmo-submit-btn">
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 2L11 13"/><path d="M22 2L15 22 11 13 2 9l20-7z"/></svg>
                        <span id="discount-submit-label">Claim Direct Discount</span>
                    </button>
                    <p class="dmo-privacy">Your information is 100% secure and never shared.</p>
                </form>

                <!-- Populated dynamically only after successful submission -->
                <div id="discount-success-section" style="display: none; text-align: center; padding: 16px 0;"></div>
            </div>
        </div>
    `;
    document.body.insertAdjacentHTML('beforeend', discountPopupHtml);
}

function setupDashboardTabs() {
    const tabs = document.querySelectorAll('.dashboard-tab-btn');
    const contents = document.querySelectorAll('.dash-tab-content');

    tabs.forEach(tab => {
        tab.addEventListener('click', () => {
            const target = tab.getAttribute('data-dash-tab');
            if (!target) return;

            tabs.forEach(t => t.classList.remove('active'));
            contents.forEach(c => c.style.display = 'none');

            tab.classList.add('active');
            const targetPane = document.getElementById(target);
            if (targetPane) targetPane.style.display = 'block';
        });
    });
}

// ── UNIFIED SHARED DISCOUNT MODAL LOGIC ──
function renderDiscountSuccessView(container, payload, onCloseModal) {
    container.replaceChildren();

    const iconWrap = document.createElement('div');
    iconWrap.className = 'dmo-success-icon';
    iconWrap.innerHTML = '<svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg>';

    const titleEl = document.createElement('h4');
    titleEl.className = 'dmo-success-title';
    titleEl.textContent = `${payload.discountPercent}% Discount Unlocked!`;

    const subEl = document.createElement('p');
    subEl.className = 'dmo-success-sub';
    subEl.textContent = `Your direct ${payload.discountPercent}% savings for ${payload.destination} is confirmed. Apply the code below when finalizing on WhatsApp.`;

    const couponBox = document.createElement('div');
    couponBox.className = 'dmo-coupon-box';

    const couponLabel = document.createElement('span');
    couponLabel.className = 'dmo-coupon-label';
    couponLabel.textContent = 'YOUR COUPON CODE';

    const couponCodeEl = document.createElement('span');
    couponCodeEl.className = 'dmo-coupon-code';
    couponCodeEl.textContent = payload.couponCode;

    const couponTip = document.createElement('span');
    couponTip.className = 'dmo-coupon-tip';
    couponTip.textContent = `Share code ${payload.couponCode} on WhatsApp to avail ${payload.discountPercent}% off`;

    couponBox.append(couponLabel, couponCodeEl, couponTip);

    const actionsWrap = document.createElement('div');
    actionsWrap.className = 'dmo-success-actions';

    const waText = [
        '*Rudraansh Yatra - Direct Discount Claim*',
        `Name: ${payload.name}`,
        `Destination: ${payload.destination}`,
        `Travellers: ${payload.travelers}`,
        payload.email ? `Email: ${payload.email}` : '',
        payload.phone ? `Phone/WhatsApp: ${payload.phone}` : '',
        `Discount Applied: ${payload.discountPercent}% OFF`,
        `Coupon Code: ${payload.couponCode}`
    ].filter(Boolean).join('\n');

    const waLink = document.createElement('a');
    waLink.href = `https://wa.me/917617617651?text=${encodeURIComponent(waText)}`;
    waLink.target = '_blank';
    waLink.rel = 'noopener noreferrer';
    waLink.className = 'dmo-wa-btn';
    waLink.innerHTML = '<i class="fa-brands fa-whatsapp"></i> Book via WhatsApp with Code';

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.id = 'discount-claim-close';
    closeBtn.className = 'dmo-back-btn';
    closeBtn.textContent = 'Awesome, Thanks!';
    closeBtn.addEventListener('click', onCloseModal);

    actionsWrap.append(waLink, closeBtn);
    container.append(iconWrap, titleEl, subEl, couponBox, actionsWrap);
}

function initializeDiscountPopup() {
    const modal = document.getElementById('discount-modal');
    if (!modal || modal.dataset.initialized === 'true') return;
    modal.dataset.initialized = 'true';

    const discountForm = document.getElementById('discount-form');
    const splitStatusEl = document.getElementById('discount-split-status');
    const successSection = document.getElementById('discount-success-section');
    const emailInput = document.getElementById('discount-email');
    const phoneInput = document.getElementById('discount-phone');
    const livePctEl = document.getElementById('discount-live-pct');
    const submitBtn = document.getElementById('discount-submit-btn');
    const submitLabel = document.getElementById('discount-submit-label');

    let autoPopupTimer = null;
    let isSubmitting = false;

    const updateSplitUI = () => {
        const { total } = computeEmailWhatsAppDiscount(
            emailInput ? emailInput.value : '',
            phoneInput ? phoneInput.value : ''
        );
        if (livePctEl) {
            livePctEl.textContent = `${total}% OFF`;
            livePctEl.classList.toggle('is-full', total >= 10);
        }
        if (submitLabel) {
            submitLabel.textContent = total > 0 ? `Unlock ${total}% Discount Code` : 'Claim Direct Discount';
        }
    };

    const closeDiscountModal = () => {
        modal.classList.remove('active');
        sessionStorage.setItem('discountPopupShown', 'true');
        if (autoPopupTimer) {
            clearTimeout(autoPopupTimer);
            autoPopupTimer = null;
        }
    };

    const openDiscountModal = () => {
        if (autoPopupTimer) {
            clearTimeout(autoPopupTimer);
            autoPopupTimer = null;
        }
        sessionStorage.setItem('discountPopupShown', 'true');
        if (discountForm) discountForm.style.display = 'block';
        if (splitStatusEl) splitStatusEl.style.display = 'flex';
        if (successSection) {
            successSection.style.display = 'none';
            successSection.replaceChildren();
        }
        updateSplitUI();
        modal.classList.add('active');
    };

    // Wire navbar CTA, banner CTA, bulletin CTA, and declarative modal triggers cleanly
    const navBtn = document.getElementById('custom-trip-btn');
    if (navBtn) {
        navBtn.textContent = 'Plan Your Trip';
        navBtn.addEventListener('click', (e) => {
            e.preventDefault();
            openDiscountModal();
        });
    }

    const bannerBtn = document.getElementById('banner-custom-trip-btn');
    if (bannerBtn) {
        const plannerSection = document.getElementById('hero-planner-wizard');
        if (plannerSection) {
            bannerBtn.addEventListener('click', (e) => {
                e.preventDefault();
                plannerSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
            });
        } else {
            bannerBtn.textContent = 'Plan Your Trip';
            bannerBtn.addEventListener('click', (e) => {
                e.preventDefault();
                openDiscountModal();
            });
        }
    }

    const bulletinOfferBtn = document.getElementById('ry-bulletin-offer-btn');
    if (bulletinOfferBtn && bulletinOfferBtn.dataset.bound !== 'true') {
        bulletinOfferBtn.dataset.bound = 'true';
        bulletinOfferBtn.addEventListener('click', (e) => {
            e.preventDefault();
            openDiscountModal();
        });
    }

    document.querySelectorAll('[data-open-discount-modal]').forEach((btn) => {
        btn.addEventListener('click', (e) => {
            e.preventDefault();
            openDiscountModal();
        });
    });

    if (emailInput) emailInput.addEventListener('input', updateSplitUI);
    if (phoneInput) phoneInput.addEventListener('input', updateSplitUI);
    updateSplitUI();

    // Auto-show once per session after 4.5 seconds (skip auto-popup on checkout page)
    const isPaymentCheckoutPage = window.location.pathname.toLowerCase().includes('payment');
    if (!isPaymentCheckoutPage && !sessionStorage.getItem('discountPopupShown')) {
        autoPopupTimer = setTimeout(() => {
            if (!modal.classList.contains('active')) {
                modal.classList.add('active');
                sessionStorage.setItem('discountPopupShown', 'true');
            }
        }, 4500);
    }

    // Close controls (button, overlay backdrop, Escape key)
    const closeBtn = document.getElementById('discount-close-btn');
    if (closeBtn) closeBtn.addEventListener('click', closeDiscountModal);

    modal.addEventListener('click', (e) => {
        if (e.target === modal) closeDiscountModal();
    });

    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && modal.classList.contains('active')) {
            closeDiscountModal();
        }
    });

    // Submit form -> persist on server -> reveal server-issued coupon code
    if (discountForm) {
        discountForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            if (isSubmitting) return;

            const nameEl = document.getElementById('discount-name');
            const travelersEl = document.getElementById('discount-travelers');
            const destEl = document.getElementById('discount-destination');
            const errorEl = document.getElementById('discount-form-error');
            const showFormError = (msg) => {
                if (errorEl) {
                    errorEl.textContent = msg;
                    errorEl.style.display = 'block';
                }
                showToast(msg, 'error');
            };
            if (errorEl) {
                errorEl.style.display = 'none';
                errorEl.textContent = '';
            }

            const name = (nameEl?.value || '').trim();
            const phone = (phoneInput?.value || '').trim();
            const email = (emailInput?.value || '').trim().toLowerCase();
            const travelers = parseInt(travelersEl?.value || '', 10);
            const destination = (destEl?.value || '').trim();

            if (!name) {
                showFormError('Please enter your full name.');
                nameEl?.focus();
                return;
            }

            const split = computeEmailWhatsAppDiscount(email, phone);
            if (split.total === 0) {
                showFormError('Enter a valid Email (+5% Off) or 10-digit WhatsApp number (+5% Off).');
                (phoneInput || emailInput)?.focus();
                return;
            }

            if (isNaN(travelers) || travelers < 1) {
                showFormError('Please enter the number of travellers.');
                travelersEl?.focus();
                return;
            }

            if (!destination) {
                showFormError('Please select a destination.');
                destEl?.focus();
                return;
            }

            isSubmitting = true;
            if (submitBtn) submitBtn.disabled = true;
            if (submitLabel) submitLabel.textContent = 'Unlocking Discount...';

            try {
                const resp = await fetch('/api/discount-registrations', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        name,
                        phone,
                        email,
                        travelers,
                        destination
                    })
                });

                const result = await resp.json().catch(() => ({}));
                if (!resp.ok || !result?.success || !result?.couponCode) {
                    throw new Error(result?.error || 'Could not process your request. Please try again.');
                }

                showToast(`${result.discountPercent}% discount unlocked!`, 'success');
                discountForm.style.display = 'none';
                if (splitStatusEl) splitStatusEl.style.display = 'none';
                if (successSection) {
                    renderDiscountSuccessView(
                        successSection,
                        {
                            name,
                            phone,
                            email,
                            travelers,
                            destination,
                            discountPercent: result.discountPercent,
                            couponCode: result.couponCode
                        },
                        closeDiscountModal
                    );
                    successSection.style.display = 'block';
                }
            } catch (err) {
                console.error('Discount claim submission error:', err);
                showToast(err.message || 'Unable to claim discount right now. Please try again.', 'error');
                updateSplitUI();
            } finally {
                isSubmitting = false;
                if (submitBtn) submitBtn.disabled = false;
            }
        });
    }
}

    // ── 3D Curved Blog Carousel ──
    const initBlogCarousel = () => {
        const container = document.querySelector('.blog-carousel-container');
        const track = document.querySelector('.blog-carousel-track');
        const originalCards = Array.from(document.querySelectorAll('.blog-carousel-track .blog-card'));
        const N = originalCards.length;
        const prevBtn = document.querySelector('.carousel-control.prev');
        const nextBtn = document.querySelector('.carousel-control.next');

        if (!container || !track || N === 0) return;

        // Ensure clones are removed
        track.querySelectorAll('.blog-card-clone').forEach(el => el.remove());

        const allCards = Array.from(document.querySelectorAll('.blog-carousel-track .blog-card'));
        const cardCount = allCards.length;

        let rafId = null;
        const throttledUpdate3DTransforms = () => {
            if (rafId) return;
            rafId = requestAnimationFrame(() => {
                rafId = null;
                // Batch all layout reads before any style writes to avoid forced reflows
                const containerRect = container.getBoundingClientRect();
                if (!containerRect.width) return;
                const containerCenter = containerRect.left + containerRect.width / 2;
                const maxDistance = containerRect.width / 2;
                const rects = new Array(cardCount);
                for (let i = 0; i < cardCount; i++) {
                    rects[i] = allCards[i].getBoundingClientRect();
                }

                for (let i = 0; i < cardCount; i++) {
                    const cardRect = rects[i];
                    const cardCenter = cardRect.left + cardRect.width / 2;
                    const offset = cardCenter - containerCenter;
                    let ratio = offset / maxDistance;
                    ratio = Math.max(-1.5, Math.min(1.5, ratio));

                    const rotateY = ratio * -20;
                    const translateZ = Math.abs(ratio) * -100;
                    const scale = 1 - Math.min(0.2, Math.abs(ratio) * 0.1);
                    const opacity = 1 - Math.min(0.5, Math.abs(ratio) * 0.3);

                    const card = allCards[i];
                    card.style.transform = `perspective(1000px) rotateY(${rotateY}deg) translateZ(${translateZ}px) scale(${scale})`;
                    card.style.opacity = opacity;
                }
            });
        };

        // Scroll listener for 3D transforms with passive flag
        container.addEventListener('scroll', throttledUpdate3DTransforms, { passive: true });
        window.addEventListener('resize', throttledUpdate3DTransforms, { passive: true });

        // Navigation button listeners with wrap-around loop
        if (prevBtn && nextBtn) {
            prevBtn.addEventListener('click', () => {
                const cardWidth = originalCards[0].offsetWidth + 30;
                const maxScrollLeft = container.scrollWidth - container.clientWidth;
                if (container.scrollLeft <= 10) {
                    container.scrollTo({ left: maxScrollLeft, behavior: 'smooth' });
                } else {
                    container.scrollBy({ left: -cardWidth, behavior: 'smooth' });
                }
            });

            nextBtn.addEventListener('click', () => {
                const cardWidth = originalCards[0].offsetWidth + 30;
                const maxScrollLeft = container.scrollWidth - container.clientWidth;
                if (container.scrollLeft >= maxScrollLeft - 10) {
                    container.scrollTo({ left: 0, behavior: 'smooth' });
                } else {
                    container.scrollBy({ left: cardWidth, behavior: 'smooth' });
                }
            });
        }

        // Drag to scroll implementation
        let isDown = false;
        let startX;
        let scrollLeft;

        container.addEventListener('mousedown', (e) => {
            if (e.target.closest('a') || e.target.closest('button')) return;
            isDown = true;
            container.classList.add('grabbing');
            startX = e.pageX - container.offsetLeft;
            scrollLeft = container.scrollLeft;
        });

        container.addEventListener('mouseleave', () => {
            isDown = false;
            container.classList.remove('grabbing');
        });

        container.addEventListener('mouseup', () => {
            isDown = false;
            container.classList.remove('grabbing');
        });

        container.addEventListener('mousemove', (e) => {
            if (!isDown) return;
            e.preventDefault();
            const x = e.pageX - container.offsetLeft;
            const walk = (x - startX) * 1.5;
            container.scrollLeft = scrollLeft - walk;
        });

        // Initialize 3D transforms only once carousel nears viewport (avoids initial load reflow)
        if ('IntersectionObserver' in window) {
            const io = new IntersectionObserver((entries) => {
                if (entries.some(e => e.isIntersecting)) {
                    io.disconnect();
                    throttledUpdate3DTransforms();
                }
            }, { rootMargin: '250px 0px' });
            io.observe(container);
        }
    };

    // Initialize carousel on DOM load
    initBlogCarousel();

    // Pay Now Button Handler for direct packages
    const payNowBtn = document.getElementById('btn-pay-now');
    if (payNowBtn) {
        payNowBtn.addEventListener('click', (e) => {
            const form = payNowBtn.closest('.inquiry-form');
            if (!form) return;

            const nameInput = form.querySelector('[name="name"]');
            const phoneInput = form.querySelector('[name="phone"]');
            const dateInput = form.querySelector('[name="date"]');
            const travelersInput = form.querySelector('[name="travelers"]');
            
            if (!nameInput || !phoneInput) return;

            if (!nameInput.value.trim()) {
                showToast('Please enter your Name.', 'error');
                nameInput.focus();
                return;
            }

            if (!phoneInput.value.trim()) {
                showToast('Please enter your Phone number.', 'error');
                phoneInput.focus();
                return;
            }

            if (dateInput && !dateInput.value) {
                showToast('Please select your Preferred Date.', 'error');
                dateInput.focus();
                return;
            }

            // Get package name and select option
            const packageNameBase = form.getAttribute('data-package') || 'Package';
            const pickupElement = form.querySelector('[name="pickup"]');
            let packageName = packageNameBase;
            let priceText = '';
            
            if (pickupElement) {
                packageName = `${packageNameBase} (${pickupElement.value})`;
                const selectedOption = pickupElement.options[pickupElement.selectedIndex];
                priceText = selectedOption.getAttribute('data-price') || '';
            } else {
                const priceEl = document.querySelector('.price-display strong');
                if (priceEl) {
                    priceText = priceEl.textContent;
                }
            }

            // Parse price
            const baseAmount = parseInt(priceText.replace(/[^0-9]/g, ''));
            if (isNaN(baseAmount) || baseAmount <= 0) {
                showToast('Payment amount is invalid or on request.', 'error');
                return;
            }

            // Compute total amount based on traveler count multiplier
            let travelerCount = 1;
            if (travelersInput) {
                const parsedCount = parseInt(travelersInput.value);
                if (!isNaN(parsedCount) && parsedCount > 0) {
                    travelerCount = parsedCount;
                }
            }
            const amount = baseAmount * travelerCount;

            // Store checkout details in sessionStorage so traveler PII is not leaked into URL logs/Referrers
            try {
                sessionStorage.setItem('ry_pending_checkout', JSON.stringify({
                    packageName: packageName,
                    amount: amount,
                    name: nameInput.value.trim(),
                    phone: phoneInput.value.trim(),
                    date: dateInput ? dateInput.value : '',
                    travelers: travelersInput ? travelersInput.value : '1'
                }));
            } catch (e) {}

            window.location.href = '/payment';
        });
    }

    // FAQ Accordion Toggle (supports .faq-item divs, <details class="faq-item">, and blog .faq-accordion-item)
    document.querySelectorAll('details.faq-item').forEach(detailsEl => {
        detailsEl.addEventListener('toggle', () => {
            const isOpen = detailsEl.hasAttribute('open');
            detailsEl.classList.toggle('open', isOpen);
            detailsEl.classList.toggle('active', isOpen);
            const icon = detailsEl.querySelector('summary i, summary .faq-icon');
            if (icon) icon.style.transform = isOpen ? 'rotate(180deg)' : 'rotate(0deg)';
        });
    });

    document.querySelectorAll('.faq-accordion-item > .faq-accordion-question').forEach(btn => {
        const item = btn.parentElement;
        const ans = item ? item.querySelector('.faq-accordion-answer') : null;
        if (!ans) return;
        btn.setAttribute('aria-expanded', 'true');
        btn.addEventListener('click', () => {
            const isCollapsed = item.classList.toggle('collapsed');
            ans.style.display = isCollapsed ? 'none' : 'block';
            btn.setAttribute('aria-expanded', String(!isCollapsed));
            const icon = btn.querySelector('i');
            if (icon) icon.style.transform = isCollapsed ? 'rotate(0deg)' : 'rotate(180deg)';
        });
    });

    document.querySelectorAll('.faq-question').forEach(button => {
        button.addEventListener('click', () => {
            const faqItem = button.parentElement;
            if (!faqItem) return;

            // Handle <details> element natively if applicable
            if (faqItem.tagName.toLowerCase() === 'details') {
                const icon = button.querySelector('i, .faq-icon');
                setTimeout(() => {
                    const isOpen = faqItem.hasAttribute('open');
                    faqItem.classList.toggle('open', isOpen);
                    faqItem.classList.toggle('active', isOpen);
                    if (icon) {
                        icon.style.transform = isOpen ? 'rotate(180deg)' : 'rotate(0deg)';
                    }
                }, 50);
                return;
            }

            const answer = faqItem.querySelector('.faq-answer');
            const icon = button.querySelector('i, .faq-icon');
            
            // Check if active
            const isActive = faqItem.classList.contains('active') || faqItem.classList.contains('open');
            
            // Close all others — reset aria-expanded too
            document.querySelectorAll('.faq-item').forEach(item => {
                if (item !== faqItem) {
                    item.classList.remove('active', 'open');
                    const otherAnswer = item.querySelector('.faq-answer');
                    if (otherAnswer) {
                        otherAnswer.style.maxHeight = null;
                        otherAnswer.style.display = '';
                    }
                    const otherIcon = item.querySelector('.faq-question i, .faq-question .faq-icon');
                    if (otherIcon) otherIcon.style.transform = 'rotate(0deg)';
                    // Reset aria-expanded on other buttons
                    const otherBtn = item.querySelector('.faq-question');
                    if (otherBtn) otherBtn.setAttribute('aria-expanded', 'false');
                }
            });
            
            if (isActive) {
                faqItem.classList.remove('active', 'open');
                if (answer) {
                    answer.style.maxHeight = null;
                    answer.style.display = '';
                }
                if (icon) icon.style.transform = 'rotate(0deg)';
                button.setAttribute('aria-expanded', 'false');
            } else {
                faqItem.classList.add('active', 'open');
                if (answer) {
                    answer.style.display = 'block';
                    const h = answer.scrollHeight > 0 ? answer.scrollHeight : 500;
                    answer.style.maxHeight = (h + 40) + 'px';
                }
                if (icon) icon.style.transform = 'rotate(180deg)';
                button.setAttribute('aria-expanded', 'true');
            }
        });
    });

    // ── 7. Blogs Listing Page: Interactive Live Search & Category Filter ──
    const blogSearchInput = document.getElementById('blog-search-input');
    const blogSearchClear = document.getElementById('blog-search-clear');
    const categoryPills = document.querySelectorAll('.blog-pill');
    const blogCards = document.querySelectorAll('.blog-grid .blog-card');
    const blogNoResults = document.getElementById('blog-no-results');
    const blogResultsMeta = document.getElementById('blog-results-meta');
    const resetSearchBtn = document.getElementById('reset-blog-search-btn');

    if (blogCards.length > 0 && (blogSearchInput || categoryPills.length > 0)) {
        let activeCategory = 'all';
        let searchQuery = '';

        const filterBlogs = () => {
            let visibleCount = 0;

            blogCards.forEach(card => {
                const category = card.getAttribute('data-category') || '';
                const title = card.getAttribute('data-title') || '';
                const excerpt = card.getAttribute('data-excerpt') || '';

                const matchesCategory = (activeCategory === 'all') || (category.toLowerCase() === activeCategory.toLowerCase());
                const matchesSearch = !searchQuery || title.includes(searchQuery) || excerpt.includes(searchQuery);

                if (matchesCategory && matchesSearch) {
                    card.style.display = 'flex';
                    visibleCount++;
                } else {
                    card.style.display = 'none';
                }
            });

            if (blogNoResults) {
                blogNoResults.style.display = visibleCount === 0 ? 'block' : 'none';
            }

            if (blogResultsMeta) {
                if (searchQuery) {
                    blogResultsMeta.textContent = `Showing ${visibleCount} results for "${searchQuery}"`;
                } else if (activeCategory !== 'all') {
                    blogResultsMeta.textContent = `Showing ${visibleCount} stories in "${activeCategory}"`;
                } else {
                    blogResultsMeta.textContent = `Showing all ${visibleCount} travel stories`;
                }
            }
        };

        if (blogSearchInput) {
            const urlQuery = new URLSearchParams(window.location.search).get('q');
            if (urlQuery && urlQuery.trim()) {
                blogSearchInput.value = urlQuery.trim();
                searchQuery = urlQuery.trim().toLowerCase();
                if (blogSearchClear) {
                    blogSearchClear.style.display = 'block';
                }
                filterBlogs();
            }

            blogSearchInput.addEventListener('input', (e) => {
                searchQuery = e.target.value.trim().toLowerCase();
                if (blogSearchClear) {
                    blogSearchClear.style.display = searchQuery.length > 0 ? 'block' : 'none';
                }
                filterBlogs();
            });
        }

        if (blogSearchClear) {
            blogSearchClear.addEventListener('click', () => {
                if (blogSearchInput) {
                    blogSearchInput.value = '';
                    searchQuery = '';
                    blogSearchClear.style.display = 'none';
                    filterBlogs();
                }
            });
        }

        categoryPills.forEach(pill => {
            pill.addEventListener('click', () => {
                categoryPills.forEach(p => p.classList.remove('active'));
                pill.classList.add('active');
                activeCategory = pill.getAttribute('data-filter') || 'all';
                filterBlogs();
            });
        });

        if (resetSearchBtn) {
            resetSearchBtn.addEventListener('click', () => {
                if (blogSearchInput) blogSearchInput.value = '';
                searchQuery = '';
                if (blogSearchClear) blogSearchClear.style.display = 'none';
                activeCategory = 'all';
                categoryPills.forEach(p => p.classList.remove('active'));
                const firstPill = document.querySelector('.blog-pill[data-filter="all"]');
                if (firstPill) firstPill.classList.add('active');
                filterBlogs();
            });
        }
    }

    // Mobile Sticky Action Bar Initialization
    function initMobileBottomBar() {
        if (document.getElementById('ry-mobile-bottom-bar')) return;
        const path = window.location.pathname.toLowerCase();
        if (path.includes('admin') || path.includes('lead-details') || path.includes('payment')) return;

        let pageContext = 'Adi Kailash & Om Parvat Yatra';
        const h1 = document.querySelector('h1');
        const rawLabel = (h1 && h1.textContent.trim())
            ? h1.textContent.trim().replace(/\s+/g, ' ')
            : (document.title ? document.title.split('|')[0].trim() : '');
        if (rawLabel) {
            let trimmed = rawLabel;
            if (trimmed.length > 56) {
                trimmed = trimmed.slice(0, 56).replace(/\s+\S*$/, '');
            }
            pageContext = trimmed.replace(/[\s,;:\-—|]+$/, '') || pageContext;
        }

        const waText = encodeURIComponent(`Namaste! I am visiting your website and inquiring about: ${pageContext}. Please share complete details.`);
        const waUrl = `https://wa.me/917617617651?text=${waText}`;

        const bar = document.createElement('div');
        bar.id = 'ry-mobile-bottom-bar';
        bar.className = 'ry-mobile-bottom-bar';
        bar.innerHTML = `
            <a href="tel:+917617617651" class="ry-mob-btn ry-mob-call" aria-label="Call Rudraansh Yatra Ground Team">
                <i class="fa-solid fa-phone"></i>
                <span>Call Now</span>
            </a>
            <a href="${waUrl}" class="ry-mob-btn ry-mob-whatsapp" target="_blank" rel="noopener noreferrer" aria-label="WhatsApp Ground Team">
                <i class="fa-brands fa-whatsapp"></i>
                <span>WhatsApp</span>
            </a>
        `;
        document.body.appendChild(bar);
        document.body.classList.add('has-ry-mob-bar');
    }
    initMobileBottomBar();

    // Shared On-Demand Language Selector Initialization
    function initSharedLanguageSelector() {
        const wrap = document.getElementById('langSelectorWrap');
        const btn = document.querySelector('.lang-selector-btn');
        if (wrap && btn && wrap.dataset.langInit !== 'true') {
            wrap.dataset.langInit = 'true';
            btn.addEventListener('click', function (e) {
                e.preventDefault();
                e.stopPropagation();
                const open = wrap.classList.toggle('open');
                btn.setAttribute('aria-expanded', String(open));
                window.loadGoogleTranslateOnce();
            });
            document.addEventListener('click', function (e) {
                if (!wrap.contains(e.target)) {
                    wrap.classList.remove('open');
                    btn.setAttribute('aria-expanded', 'false');
                }
            });
            const dd = wrap.querySelector('.lang-dropdown');
            const options = dd ? Array.from(dd.querySelectorAll('.lang-option')) : [];
            options.forEach(opt => {
                if (!opt.hasAttribute('tabindex')) opt.setAttribute('tabindex', '0');
                opt.addEventListener('keydown', function (e) {
                    const idx = options.indexOf(opt);
                    if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        opt.click();
                    } else if (e.key === 'ArrowDown') {
                        e.preventDefault();
                        options[(idx + 1) % options.length]?.focus();
                    } else if (e.key === 'ArrowUp') {
                        e.preventDefault();
                        options[(idx - 1 + options.length) % options.length]?.focus();
                    } else if (e.key === 'Escape') {
                        e.preventDefault();
                        wrap.classList.remove('open');
                        btn.setAttribute('aria-expanded', 'false');
                        btn.focus();
                    }
                });
            });
            btn.addEventListener('keydown', function (e) {
                if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    if (!wrap.classList.contains('open')) {
                        wrap.classList.add('open');
                        btn.setAttribute('aria-expanded', 'true');
                        window.loadGoogleTranslateOnce();
                    }
                    options[0]?.focus();
                } else if (e.key === 'Escape') {
                    wrap.classList.remove('open');
                    btn.setAttribute('aria-expanded', 'false');
                }
            });
            if (dd) {
                dd.addEventListener('click', function (e) {
                    e.stopPropagation();
                });
            }
        }

        try {
            const saved = localStorage.getItem('ry_lang');
            const hasGoogCookie = /googtrans=\/en\/[a-z]+/i.test(document.cookie);
            if ((saved && saved !== 'en') || hasGoogCookie) {
                if (saved && saved !== 'en') {
                    const chosen = document.querySelector('.lang-option[data-lang="' + saved + '"]');
                    const btnLabel = document.querySelector('.lang-selector-btn .lang-label');
                    if (chosen && btnLabel) {
                        btnLabel.textContent = chosen.dataset.name || 'Language';
                    }
                    document.querySelectorAll('.lang-option').forEach(function (el) {
                        el.classList.toggle('active', el.dataset.lang === saved);
                    });
                }
                window.loadGoogleTranslateOnce();
            }
        } catch (e) {}
    }
    initSharedLanguageSelector();

});

// ===== Shared On-Demand Google Translate Loader (global handlers for header language selector) =====
(function () {
    if (typeof window === 'undefined' || window.__ryTranslateLoaded) return;
    window.__ryTranslateLoaded = true;
    var _gtLoading = false;

    function ensureGoogleTranslateContainer() {
        if (!document.getElementById('google_translate_element') && document.body) {
            var el = document.createElement('div');
            el.id = 'google_translate_element';
            document.body.appendChild(el);
        }
    }

    window.loadGoogleTranslateOnce = function (cb) {
        ensureGoogleTranslateContainer();
        if (window.google && window.google.translate) {
            if (cb) cb();
            return;
        }
        window._gtPendingCb = cb || window._gtPendingCb;
        if (_gtLoading) return;
        _gtLoading = true;
        var s = document.createElement('script');
        s.async = true;
        s.src = 'https://translate.google.com/translate_a/element.js?cb=googleTranslateElementInit';
        document.body.appendChild(s);
    };

    window.googleTranslateElementInit = function () {
        ensureGoogleTranslateContainer();
        new google.translate.TranslateElement({
            pageLanguage: 'en',
            includedLanguages: 'hi,bn,gu,mr,ta,kn,te,ml,pa,ne,or',
            autoDisplay: false,
            layout: google.translate.TranslateElement.InlineLayout.SIMPLE
        }, 'google_translate_element');
        if (typeof window._gtPendingCb === 'function') {
            var fn = window._gtPendingCb;
            window._gtPendingCb = null;
            setTimeout(fn, 250);
        }
    };

    function setGoogleTranslateCookie(lang) {
        var domain = window.location.hostname;
        var cookieVal = (lang === 'en' ? '' : '/en/' + lang);
        if (lang === 'en') {
            document.cookie = 'googtrans=; Path=/; Expires=Thu, 01 Jan 1970 00:00:01 GMT;';
            document.cookie = 'googtrans=; Path=/; Domain=' + domain + '; Expires=Thu, 01 Jan 1970 00:00:01 GMT;';
            document.cookie = 'googtrans=; Path=/; Domain=.' + domain + '; Expires=Thu, 01 Jan 1970 00:00:01 GMT;';
        } else {
            document.cookie = 'googtrans=' + cookieVal + '; Path=/;';
            document.cookie = 'googtrans=' + cookieVal + '; Path=/; Domain=' + domain + ';';
            document.cookie = 'googtrans=' + cookieVal + '; Path=/; Domain=.' + domain + ';';
        }
    }

    function applyGoogleTranslateSelect(langCode) {
        var selectEl = document.querySelector('.goog-te-combo') || document.querySelector('#google_translate_element select');
        if (selectEl) {
            selectEl.value = (langCode === 'en' ? '' : langCode);
            selectEl.dispatchEvent(new Event('change', { bubbles: true }));
            selectEl.dispatchEvent(new Event('input', { bubbles: true }));
            return true;
        }
        return false;
    }

    window.rudraSetLanguage = function (langCode) {
        setGoogleTranslateCookie(langCode);
        try { localStorage.setItem('ry_lang', langCode); } catch (e) {}

        document.querySelectorAll('.lang-option').forEach(function (el) {
            el.classList.toggle('active', el.dataset.lang === langCode);
        });
        var chosen = document.querySelector('.lang-option[data-lang="' + langCode + '"]');
        var btnLabel = document.querySelector('.lang-selector-btn .lang-label');
        if (chosen && btnLabel) {
            btnLabel.textContent = chosen.dataset.name || 'Language';
        }
        var wrap = document.getElementById('langSelectorWrap');
        if (wrap) wrap.classList.remove('open');

        if (!applyGoogleTranslateSelect(langCode)) {
            window.loadGoogleTranslateOnce(function () {
                if (!applyGoogleTranslateSelect(langCode)) {
                    window.location.reload();
                }
            });
        }
    };

    // WebMCP (W3C / Chrome navigator.modelContext) tool registration for in-browser AI agents
    (function setupWebMcpTools() {
        var cachedTreksData = null;

        async function getTreksCatalog() {
            if (cachedTreksData) return cachedTreksData;
            var response = await fetch('/data/treks.json', { headers: { Accept: 'application/json' } });
            if (!response.ok) {
                throw new Error('Failed to load /data/treks.json (HTTP ' + response.status + ')');
            }
            cachedTreksData = await response.json();
            return cachedTreksData;
        }

        function computeDiscountPercent(groupSize) {
            var n = Number(groupSize) || 1;
            if (n >= 8) return 10;
            if (n >= 5) return 5;
            if (n >= 3) return 3;
            return 0;
        }

        function findCatalogPackage(data, query) {
            var packages = (data && data.packages) || {};
            if (!query || typeof query !== 'string') return null;
            var norm = query.trim().toLowerCase().replace(/^\/+/, '');
            if (packages[norm]) return packages[norm];
            var values = Object.values(packages);
            for (var i = 0; i < values.length; i += 1) {
                var slug = String(values[i].slug || '').toLowerCase().replace(/^\/+/, '');
                if (slug === norm || values[i].name.toLowerCase() === norm) return values[i];
            }
            for (var j = 0; j < values.length; j += 1) {
                var hay = (values[j].id + ' ' + values[j].slug + ' ' + values[j].name).toLowerCase();
                if (hay.indexOf(norm) !== -1) return values[j];
            }
            return null;
        }

        function wrapToolResult(payload) {
            return {
                content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
                structuredContent: payload
            };
        }

        function registerToolsNow() {
            if (window.__ryWebMcpRegistered) return true;
            var mc =
                (typeof navigator !== 'undefined' && navigator.modelContext) ||
                (typeof document !== 'undefined' && document.modelContext);
            if (!mc || typeof mc.registerTool !== 'function') return false;

            var tools = [
                {
                    name: 'list_yatra_packages',
                    description: 'List verified Kumaon Himalaya pilgrimage and trek packages operated by Rudraansh Yatra with INR pricing, durations, start hubs, altitudes, seasons, and permit requirements.',
                    inputSchema: {
                        type: 'object',
                        properties: {
                            search: {
                                type: 'string',
                                description: 'Optional destination keyword or slug (e.g. adi-kailash, darma, khaliya, panchachuli, patal).'
                            },
                            startPoint: {
                                type: 'string',
                                description: 'Optional departure hub key (e.g. pithoragarh, kathgodam, delhi_ncr).'
                            }
                        },
                        additionalProperties: false
                    },
                    annotations: { readOnlyHint: true },
                    execute: async function (args) {
                        var input = args && typeof args === 'object' ? args : {};
                        var catalog = await getTreksCatalog();
                        var search = typeof input.search === 'string' ? input.search.trim().toLowerCase() : '';
                        var hub = typeof input.startPoint === 'string' ? input.startPoint.trim().toLowerCase() : '';
                        var items = Object.values(catalog.packages || {}).filter(function (pkg) {
                            if (search) {
                                var hay = (pkg.id + ' ' + pkg.name + ' ' + pkg.slug).toLowerCase();
                                if (hay.indexOf(search) === -1) return false;
                            }
                            if (hub) {
                                var keys = Object.keys(pkg.pricesByStartPoint || {});
                                return keys.some(function (k) { return k.toLowerCase().indexOf(hub) !== -1; });
                            }
                            return true;
                        });
                        return wrapToolResult({ ok: true, count: items.length, packages: items });
                    }
                },
                {
                    name: 'get_ilp_requirements',
                    description: 'Get Inner Line Permit (ILP) rules, issuing authority, best travel season, and document checklist for a Rudraansh Yatra expedition.',
                    inputSchema: {
                        type: 'object',
                        properties: {
                            packageQuery: {
                                type: 'string',
                                description: 'Package ID, slug, or destination name (e.g. adi-kailash-pithoragarh, darma-valley, khaliya-top).'
                            }
                        },
                        required: ['packageQuery'],
                        additionalProperties: false
                    },
                    annotations: { readOnlyHint: true },
                    execute: async function (args) {
                        var input = args && typeof args === 'object' ? args : {};
                        var catalog = await getTreksCatalog();
                        var pkg = findCatalogPackage(catalog, input.packageQuery);
                        if (!pkg) {
                            return wrapToolResult({
                                ok: false,
                                error: 'Package not found.',
                                availableIds: Object.keys(catalog.packages || {})
                            });
                        }
                        var permitStr = String(pkg.permitRequired || '');
                        var needsIlp = permitStr.toLowerCase().indexOf('ilp') !== -1 &&
                            permitStr.toLowerCase().indexOf('none') !== 0;
                        return wrapToolResult({
                            ok: true,
                            packageId: pkg.id,
                            packageName: pkg.name,
                            requiresInnerLinePermit: needsIlp,
                            permitRequired: pkg.permitRequired,
                            season: pkg.season || {}
                        });
                    }
                },
                {
                    name: 'calculate_group_quote',
                    description: 'Calculate estimated per-person and total INR trip cost for a Rudraansh Yatra package using verified base pricing and group discounts (3-4 pax: 3%, 5-7 pax: 5%, 8+ pax: 10%).',
                    inputSchema: {
                        type: 'object',
                        properties: {
                            packageQuery: {
                                type: 'string',
                                description: 'Package ID, slug, or name.'
                            },
                            startPoint: {
                                type: 'string',
                                description: 'Optional start hub (pithoragarh, kathgodam, delhi_ncr, delhi_dehradun).'
                            },
                            groupSize: {
                                type: 'integer',
                                minimum: 1,
                                maximum: 50,
                                description: 'Number of travellers.'
                            }
                        },
                        required: ['packageQuery', 'groupSize'],
                        additionalProperties: false
                    },
                    annotations: { readOnlyHint: true },
                    execute: async function (args) {
                        var input = args && typeof args === 'object' ? args : {};
                        var catalog = await getTreksCatalog();
                        var pkg = findCatalogPackage(catalog, input.packageQuery);
                        if (!pkg) {
                            return wrapToolResult({ ok: false, error: 'Package not found.' });
                        }
                        var prices = pkg.pricesByStartPoint || {};
                        var hubs = Object.keys(prices);
                        var reqHub = typeof input.startPoint === 'string' ? input.startPoint.trim().toLowerCase() : '';
                        var chosenHub =
                            hubs.find(function (k) { return k.toLowerCase() === reqHub; }) ||
                            hubs.find(function (k) { return reqHub && k.toLowerCase().indexOf(reqHub) !== -1; }) ||
                            hubs[0];
                        var info = prices[chosenHub];
                        if (!info) {
                            return wrapToolResult({ ok: false, error: 'No tariff configured for this start point.' });
                        }
                        var groupSize = Math.max(1, Math.min(50, Math.round(Number(input.groupSize) || 1)));
                        var discountPct = computeDiscountPercent(groupSize);
                        var baseInr = Number(info.priceInr);
                        var finalPerPersonInr = Math.round(baseInr * (1 - discountPct / 100));
                        return wrapToolResult({
                            ok: true,
                            packageId: pkg.id,
                            packageName: pkg.name,
                            startPoint: chosenHub,
                            durationLabel: info.label,
                            groupSize: groupSize,
                            basePricePerPersonInr: baseInr,
                            groupDiscountPercent: discountPct,
                            estimatedPerPersonInr: finalPerPersonInr,
                            estimatedTotalInr: finalPerPersonInr * groupSize,
                            currency: 'INR'
                        });
                    }
                }
            ];

            tools.forEach(function (tool) {
                try {
                    Promise.resolve(mc.registerTool(tool)).catch(function () {});
                } catch (e) {
                    // Ignore registration errors on partial browser implementations
                }
            });
            window.__ryWebMcpRegistered = true;
            return true;
        }

        if (!registerToolsNow() && typeof document !== 'undefined') {
            document.addEventListener('DOMContentLoaded', registerToolsNow, { once: true });
        }
    })();
})();
