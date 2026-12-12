<script>
	import { onMount, tick } from 'svelte';
	import { fade, fly } from 'svelte/transition';
	import { cubicOut } from 'svelte/easing';
	import { Spring, prefersReducedMotion } from 'svelte/motion';
	import { parseInput, toGrams, AMBIGUOUS_UNITS, VESSEL_SIZES, VESSEL_ICONS, hasAmbiguousUnit } from '$lib/parser.js';
	import { cleanupBadAliases, findFood, saveFood, bumpUsage, logMeal, getTodaysMeals, clearTodaysMeals, seedIfEmpty, getAllFoods, deleteMeal, deleteMealItem, getAllMeals, getFrequentFoods, searchFoods, getMealsForDays, getUnsyncedMeals, markMealsSyncedToHealth } from '$lib/db.js';
	import { SEED_FOODS } from '$lib/seeds.js';
	import { calculateBMR, calculateTDEE, calculateNutritionPlan, cmToFtIn, ACTIVITY_LEVELS, OBJECTIVES } from '$lib/calculator.js';

	/** Get local date string YYYY-MM-DD */
	function getLocalDateStr(date = new Date()) {
		return date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0');
	}

	let input = $state('');
	let meals = $state([]); // { id, rawInput, items, logged_at }
	let status = $state(null); // { type: 'loading'|'error'|'success', message: '' }
	let dbCount = $state(0);
	let loading = $state(false);
	
	/* Portion size picker state */
	let sizePicker = $state(null); // { items: [{parsedItem, food, source}], currentIdx: 0 }
	let sizePickerAnimating = $state(false);
	/* Food disambiguation picker state */
	let foodPicker = $state(null); // { query, parsedItem, candidates: [...foods], resolvedItems, missed, rawInput, remainingParsed }
	let foodPickerAnimating = $state(false);
	let removingItems = $state(new Set());
	let theme = $state('dark');
	let activeTab = $state('daily');

	const NAV_TABS = [
		{ id: 'daily', label: 'Daily', icon: 'dashboard' },
		{ id: 'log', label: 'Log', icon: 'list_alt' },
		{ id: 'insights', label: 'Insights', icon: 'insights' },
		{ id: 'profile', label: 'Profile', icon: 'person' }
	];

	/* Travelling liquid-glass lens physics for bottom navigation */
	const navLens = new Spring(0, { stiffness: 0.2, damping: 0.74, precision: 0.002 });
	const navSwell = new Spring(1, { stiffness: 0.26, damping: 0.62, precision: 0.002 });
	/** @type {HTMLDivElement | null} */
	let navTrackEl = $state(null);
	let isNavPressed = $state(false);
	let isNavDragging = $state(false);
	/** @type {number | null} */
	let navDragPointerId = null;
	let navDragStartX = 0;
	let suppressNextNavClick = false;
	let navGlint = $state({ visible: false, x: 0 });

	let navClampedPos = $derived(Math.max(0, Math.min(NAV_TABS.length - 1, navLens.current)));
	let navClipLeft = $derived((navClampedPos / NAV_TABS.length) * 100);
	let navClipRight = $derived(((NAV_TABS.length - 1 - navClampedPos) / NAV_TABS.length) * 100);
	let navLensRightEdge = $derived(100 - navClipRight);
	let navBaseClipPath = $derived(
		`polygon(evenodd, 0% 0%, 100% 0%, 100% 100%, 0% 100%, 0% 0%, ${navClipLeft}% 0%, ${navClipLeft}% 100%, ${navLensRightEdge}% 100%, ${navLensRightEdge}% 0%, ${navClipLeft}% 0%)`
	);
	let navTravelStretch = $derived(
		prefersReducedMotion.current ? 0 : Math.min(0.1, Math.abs(navLens.target - navLens.current) * 0.06)
	);
	let navLensScaleX = $derived(prefersReducedMotion.current ? 1 : navSwell.current + navTravelStretch);
	let navLensScaleY = $derived(prefersReducedMotion.current ? 1 : navSwell.current - navTravelStretch * 0.35);

	$effect(() => {
		if (!isNavDragging) {
			const idx = NAV_TABS.findIndex(t => t.id === activeTab);
			if (idx >= 0) {
				navLens.set(idx, prefersReducedMotion.current ? { instant: true } : undefined);
			}
		}
	});

	/* Log tab state */
	let searchQuery = $state('');
	let searchResults = $state([]);
	let recentMeals = $state([]);
	let frequentFoods = $state([]);
	let searching = $state(false);
	/** @type {string | null} which date card is expanded */
	let expandedDate = $state(null);

	/* PWA Install state */
	let deferredPrompt = null;
	let showInstallBanner = $state(false);

	/* Drawer state */
	let isDrawerOpen = $state(false);

	/* Voice input state */
	let isListening = $state(false);
	let speechSupported = $state(false);
	let speechRecognition = null;

	/* Daily Briefing state */
	let summaryText = $state('');
	let summaryLoading = $state(false);
	let summaryError = $state('');

	/* Google Health (Fitbit Air) sync state */
	let healthConfigured = $state(false);
	let healthConnected = $state(false);
	let healthSyncing = $state(false);
	let healthPendingCount = $state(0);
	let healthMessage = $state('');
	let healthError = $state('');

	async function refreshHealthStatus() {
		try {
			const pending = await getUnsyncedMeals(7);
			healthPendingCount = pending.length;
		} catch {
			healthPendingCount = 0;
		}

		try {
			const res = await fetch('/api/health/status');
			if (res.ok) {
				const data = await res.json();
				healthConfigured = Boolean(data.configured);
				healthConnected = Boolean(data.connected);
			}
		} catch {
			/* Ignore offline status check errors */
		}
	}

	const HEALTH_PENDING_DELETES_KEY = 'iatethis_health_pending_deletes';

	/** @returns {string[]} */
	function getQueuedHealthDeletes() {
		try {
			const raw = localStorage.getItem(HEALTH_PENDING_DELETES_KEY);
			const parsed = raw ? JSON.parse(raw) : [];
			return Array.isArray(parsed) ? parsed : [];
		} catch {
			return [];
		}
	}

	/** @param {string[]} names */
	function setQueuedHealthDeletes(names) {
		try {
			if (names.length === 0) {
				localStorage.removeItem(HEALTH_PENDING_DELETES_KEY);
			} else {
				localStorage.setItem(HEALTH_PENDING_DELETES_KEY, JSON.stringify(names));
			}
		} catch {
			/* Ignore storage errors */
		}
	}

	/** @param {string[]} names */
	async function deleteHealthPoints(names = []) {
		const merged = Array.from(new Set([...getQueuedHealthDeletes(), ...names.filter(Boolean)]));
		if (merged.length === 0) return;

		if (!healthConnected || (typeof navigator !== 'undefined' && !navigator.onLine)) {
			setQueuedHealthDeletes(merged);
			return;
		}

		try {
			const res = await fetch('/api/health/delete', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ names: merged })
			});

			if (res.ok) {
				setQueuedHealthDeletes([]);
			} else if (res.status === 401) {
				healthConnected = false;
				setQueuedHealthDeletes(merged);
			} else {
				setQueuedHealthDeletes(merged);
			}
		} catch {
			setQueuedHealthDeletes(merged);
		}
	}

	/**
	 * Push unsynced meals (or a specific newly logged list) to Google Health API.
	 * @param {any[] | null} [explicitMeals]
	 */
	async function syncMealsToHealth(explicitMeals = null) {
		if (!healthConnected || healthSyncing) return;
		if (typeof navigator !== 'undefined' && !navigator.onLine) return;

		healthSyncing = true;
		healthError = '';
		try {
			await deleteHealthPoints([]);
			const targetMeals = explicitMeals || (await getUnsyncedMeals(7));
			const mealsToSend = targetMeals
				.map(m => ({
					id: m.id,
					logged_at: m.logged_at,
					items: (m.items || []).filter(/** @param {any} it */ (it) => !it?.health_point_name)
				}))
				.filter(m => m.items.length > 0);

			if (!mealsToSend.length) {
				healthPendingCount = 0;
				return;
			}

			const utcOffsetSeconds = -new Date().getTimezoneOffset() * 60;
			const res = await fetch('/api/health/sync', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					meals: mealsToSend,
					utcOffsetSeconds
				})
			});

			if (res.status === 401) {
				healthConnected = false;
				healthError = 'Session expired. Reconnect Google Health.';
				return;
			}

			const data = await res.json().catch(() => ({}));
			if (!res.ok) {
				healthError = data.error || 'Could not sync with Google Health.';
				return;
			}

			if (Array.isArray(data.syncedMeals) && data.syncedMeals.length > 0) {
				await markMealsSyncedToHealth(data.syncedMeals);
			} else if (Array.isArray(data.syncedMealIds) && data.syncedMealIds.length > 0) {
				await markMealsSyncedToHealth(data.syncedMealIds);
			}

			const remaining = await getUnsyncedMeals(7);
			healthPendingCount = remaining.length;

			if (data.failedItems > 0) {
				healthError = data.errors?.[0] || `${data.failedItems} item(s) failed to sync.`;
			} else if (data.syncedItems > 0) {
				healthMessage = `Synced ${data.syncedItems} item${data.syncedItems === 1 ? '' : 's'} to Google Health`;
				setTimeout(() => { healthMessage = ''; }, 3500);
			}
		} catch {
			healthError = 'Network error syncing to Google Health.';
		} finally {
			healthSyncing = false;
		}
	}

	async function disconnectGoogleHealth() {
		healthError = '';
		healthMessage = '';
		try {
			await fetch('/api/health/disconnect', { method: 'POST' });
		} catch {
			/* Clear local state even on network failure */
		}
		healthConnected = false;
	}

	let briefingParts = $derived.by(() => {
		if (!summaryText) return { headline: '', body: '' };
		const newlineIndex = summaryText.indexOf('\n');
		const cleanLine = (str) => str.replace(/^[\*#_"'`\s]+|[\*#_"'`\s]+$/g, '').trim();
		if (newlineIndex === -1) {
			return { headline: cleanLine(summaryText), body: '' };
		}
		const rawHeadline = summaryText.slice(0, newlineIndex);
		return {
			headline: cleanLine(rawHeadline),
			body: summaryText.slice(newlineIndex).trim()
		};
	});

	async function fetchDailySummary() {
		if (!meals.length || summaryLoading) return;
		summaryLoading = true;
		summaryError = '';
		summaryText = '';
		try {
			const allItems = meals.flatMap(m => m.items);

			// Calculate week history context dynamically
			const pastMeals = await getMealsForDays(7);
			const uniqueDates = new Set(pastMeals.map(m => m.date || getLocalDateStr(new Date(m.logged_at))));
			const daysTracked = Math.max(1, uniqueDates.size);

			let totalPastCal = 0;
			let totalPastProtein = 0;
			for (const m of pastMeals) {
				for (const item of (m.items || [])) {
					totalPastCal += item.cal || 0;
					totalPastProtein += item.protein || 0;
				}
			}

			// Local time context
			const now = new Date();
			const hour = now.getHours();
			const period = hour < 12 ? 'morning' : hour < 17 ? 'afternoon' : hour < 21 ? 'evening' : 'night';
			const formattedTime = now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

			const res = await fetch('/api/summary', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					items: allItems,
					totals,
					time: {
						hour,
						period,
						formatted: formattedTime
					},
					profile: {
						name: profileName !== 'You' ? profileName : null,
						objective: profileObjective,
						goals: {
							cal: goals.cal,
							protein: goals.protein,
							fat: goals.fat,
							carbs: goals.carbs,
							fiber: goals.fiber
						}
					},
					week: {
						days_tracked: daysTracked,
						avg_cal: Math.round(totalPastCal / daysTracked),
						avg_protein: Math.round(totalPastProtein / daysTracked)
					}
				})
			});
			if (!res.ok) {
				const data = await res.json().catch(() => ({}));
				throw new Error(data.error || 'Failed to generate briefing');
			}

			const contentType = res.headers.get('content-type') || '';
			if (contentType.includes('text/event-stream')) {
				const reader = res.body?.getReader();
				if (!reader) throw new Error('Streaming unavailable');
				const decoder = new TextDecoder();
				let buffer = '';

				while (true) {
					const { value, done } = await reader.read();
					if (done) break;
					buffer += decoder.decode(value, { stream: true });
					const lines = buffer.split('\n');
					buffer = lines.pop() || '';

					for (const line of lines) {
						const trimmed = line.trim();
						if (!trimmed || !trimmed.startsWith('data:')) continue;
						const dataStr = trimmed.slice(5).trim();
						if (dataStr === '[DONE]') break;
						try {
							const parsed = JSON.parse(dataStr);
							if (parsed.response) {
								summaryText += parsed.response;
							}
						} catch (e) {
							// Ignore incomplete chunk
						}
					}
				}
			} else {
				const data = await res.json();
				summaryText = data.summary || '';
			}
		} catch (err) {
			summaryError = err.message || 'Could not load briefing';
		} finally {
			summaryLoading = false;
		}
	}

	/* Insights tab state */
	let insightsMeals = $state([]);
	/** @type {any[]} full meal history, for true streak counting */
	let allMeals = $state([]);

	let insightsData = $derived.by(() => {
		const now = new Date();
		const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
		
		// Build last 7 days
		const days = [];
		for (let i = 6; i >= 0; i--) {
			const d = new Date(now);
			d.setDate(d.getDate() - i);
			const dateStr = getLocalDateStr(d);
			days.push({ label: dayNames[d.getDay()], date: dateStr, cal: 0, protein: 0, carbs: 0, fat: 0, fiber: 0 });
		}
		
		// Fill in data from meals
		for (const meal of insightsMeals) {
			const mealDate = meal.date || getLocalDateStr(new Date(meal.logged_at));
			const day = days.find(d => d.date === mealDate);
			if (day) {
				for (const item of meal.items) {
					day.cal += item.cal || 0;
					day.protein += item.protein || 0;
					day.carbs += item.carbs || 0;
					day.fat += item.fat || 0;
					day.fiber += item.fiber || 0;
				}
			}
		}
		
		// Compute aggregates
		const daysWithData = days.filter(d => d.cal > 0);
		const totalDays = daysWithData.length || 1;
		const avgCal = Math.round(daysWithData.reduce((s, d) => s + d.cal, 0) / totalDays);
		const avgProtein = Math.round(daysWithData.reduce((s, d) => s + d.protein, 0) / totalDays);
		const maxCal = Math.max(...days.map(d => d.cal), 1);
		
		// Macro totals for donut
		const totalProtein = daysWithData.reduce((s, d) => s + d.protein, 0);
		const totalCarbs = daysWithData.reduce((s, d) => s + d.carbs, 0);
		const totalFat = daysWithData.reduce((s, d) => s + d.fat, 0);
		const macroTotal = totalProtein + totalCarbs + totalFat || 1;
		
		// Days where calorie goal was met
		const targetsHit = daysWithData.filter(d => d.cal >= goals.cal * 0.8).length;
		
		// Streak — consecutive days with logged food, counted from the FULL history
		// (not just the 7-day window). If today isn't logged yet, the streak is
		// anchored on yesterday so it doesn't zero out during the day.
		const loggedDates = new Set(
			allMeals
				.filter(m => m.items.some(/** @param {any} it */ (it) => (it.cal || 0) > 0))
				.map(m => m.date || getLocalDateStr(new Date(m.logged_at)))
		);
		const anchor = new Date();
		if (!loggedDates.has(getLocalDateStr(anchor))) anchor.setDate(anchor.getDate() - 1);
		let streak = 0;
		while (loggedDates.has(getLocalDateStr(anchor))) {
			streak++;
			anchor.setDate(anchor.getDate() - 1);
		}
		
		// Top food
		const foodCounts = {};
		for (const meal of insightsMeals) {
			for (const item of meal.items) {
				foodCounts[item.name] = (foodCounts[item.name] || 0) + 1;
			}
		}
		const topFood = Object.entries(foodCounts).sort((a, b) => b[1] - a[1])[0];
		
		// Date range label
		const startDate = new Date(days[0].date);
		const endDate = new Date(days[6].date);
		const dateRange = `${startDate.toLocaleDateString('en-IN', { month: 'short', day: 'numeric' })} - ${endDate.toLocaleDateString('en-IN', { month: 'short', day: 'numeric' })}`;
		
		return {
			days,
			avgCal,
			avgProtein,
			maxCal,
			proteinPct: Math.round((totalProtein / macroTotal) * 100),
			carbsPct: Math.round((totalCarbs / macroTotal) * 100),
			fatPct: Math.round((totalFat / macroTotal) * 100),
			targetsHit,
			totalDays,
			streak,
			topFood: topFood ? topFood[0] : '—',
			dateRange
		};
	});

	/* Macro goals (daily targets) — loaded from localStorage */
	const defaultGoals = { cal: 2800, protein: 150, carbs: 300, fat: 80, fiber: 30 };
	let goals = $state({ ...defaultGoals });

	/* Profile state */
	let profileName = $state('You');
	let profileObjective = $state('maintenance'); // 'muscle_gain' | 'fat_loss' | 'maintenance'
	let profileWeight = $state(70);
	let profileTargetWeight = $state(70);
	let profileHeight = $state(175);
	let profileAge = $state(25);
	let profileSex = $state('male'); // 'male' | 'female' | 'other'
	let profileActivity = $state('moderate'); // 'sedentary' | 'light' | 'moderate' | 'active'
	let profileCalibrated = $state(false);
	let profileSaved = $state(false);
	let profilePicture = $state(null);

	/* Onboarding & Calibration wizard state */
	let showOnboarding = $state(false);
	let onboardingStep = $state(1); // 1 = Body, 2 = Goal & Activity, 3 = Plan Preview
	let showCalibrateBanner = $state(false);
	let stepDirection = $state(1); // 1 = forward, -1 = back
	let animatedCal = $state(0);

	function triggerCalorieRollup(target) {
		const startVal = Math.round(target * 0.55);
		animatedCal = startVal;
		const duration = 400; // ms
		const startTime = performance.now();

		function frame(now) {
			const elapsed = now - startTime;
			const progress = Math.min(1, elapsed / duration);
			// easeOutCubic
			const ease = 1 - Math.pow(1 - progress, 3);
			animatedCal = Math.round(startVal + (target - startVal) * ease);
			if (progress < 1) {
				requestAnimationFrame(frame);
			} else {
				animatedCal = target;
			}
		}
		requestAnimationFrame(frame);
	}

	function goToStep(nextStep) {
		stepDirection = nextStep > onboardingStep ? 1 : -1;
		onboardingStep = nextStep;
		if (nextStep === 3) {
			triggerCalorieRollup(wizardPlan.targetCal);
		}
	}

	/* Reactively calculate preview plan for wizard */
	let wizardPlan = $derived(calculateNutritionPlan({
		weightKg: profileWeight,
		heightCm: profileHeight,
		age: profileAge,
		sex: profileSex,
		activityLevel: profileActivity,
		objective: profileObjective
	}));

	/* Macro slider percentages */
	let proteinPct = $state(30);
	let carbsPct = $state(40);
	let fatPct = $state(30);

	/* Derived gram values from calorie target + percentages */
	let proteinGrams = $derived(Math.round((goals.cal * (proteinPct / 100)) / 4));
	let carbsGrams = $derived(Math.round((goals.cal * (carbsPct / 100)) / 4));
	let fatGrams = $derived(Math.round((goals.cal * (fatPct / 100)) / 9));

	function loadProfile() {
		try {
			const saved = localStorage.getItem('iatethis_profile');
			if (saved) {
				const p = JSON.parse(saved);
				goals = { ...defaultGoals, ...p.goals };
				profileName = p.name || 'You';
				profileObjective = p.objective || 'maintenance';
				profileWeight = p.weight || 70;
				profileTargetWeight = p.targetWeight || 70;
				profileHeight = p.height || 175;
				profileAge = p.age || 25;
				profileSex = p.sex || 'male';
				profileActivity = p.activity || 'moderate';
				profileCalibrated = !!p.calibrated;
				proteinPct = p.proteinPct || 30;
				carbsPct = p.carbsPct || 40;
				fatPct = p.fatPct || 30;
				profilePicture = p.profilePicture || null;
			}
		} catch (e) { /* ignore corrupt data */ }
	}

	function saveProfile() {
		/* Recalculate macro gram goals from percentages */
		goals.protein = proteinGrams;
		goals.carbs = carbsGrams;
		goals.fat = fatGrams;

		const profile = {
			goals: { ...goals },
			name: profileName,
			objective: profileObjective,
			weight: profileWeight,
			targetWeight: profileTargetWeight,
			height: profileHeight,
			age: profileAge,
			sex: profileSex,
			activity: profileActivity,
			calibrated: profileCalibrated,
			profilePicture,
			proteinPct,
			carbsPct,
			fatPct
		};
		localStorage.setItem('iatethis_profile', JSON.stringify(profile));
		profileSaved = true;
		setTimeout(() => profileSaved = false, 2000);
	}

	function applyCalibratedPlan(planToApply = wizardPlan) {
		goals.cal = planToApply.targetCal;
		proteinPct = planToApply.proteinPct;
		carbsPct = planToApply.carbsPct;
		fatPct = planToApply.fatPct;
		goals.protein = planToApply.proteinGrams;
		goals.carbs = planToApply.carbsGrams;
		goals.fat = planToApply.fatGrams;
		goals.fiber = planToApply.fiberGrams;
		profileCalibrated = true;

		saveProfile();
		localStorage.setItem('iatethis_onboarded', 'true');
		showOnboarding = false;
		showCalibrateBanner = false;
	}

	function skipOnboarding() {
		localStorage.setItem('iatethis_onboarded', 'true');
		showOnboarding = false;
	}

	function openCalibrationWizard() {
		showOnboarding = true;
		onboardingStep = 1;
		stepDirection = 1;
	}

	function dismissCalibrateBanner() {
		showCalibrateBanner = false;
		localStorage.setItem('iatethis_calibrate_dismissed', 'true');
	}

	function handleProfileUpload(e) {
		const file = e.target.files[0];
		if (!file) return;
		const reader = new FileReader();
		reader.onload = (event) => {
			profilePicture = event.target.result;
			saveProfile();
		};
		reader.readAsDataURL(file);
	}

	/* Adjust sliders so they always sum to 100 */
	function adjustSlider(changed) {
		if (changed === 'protein') {
			const remaining = 100 - proteinPct;
			const oldOther = carbsPct + fatPct || 1;
			carbsPct = Math.round((carbsPct / oldOther) * remaining);
			fatPct = 100 - proteinPct - carbsPct;
		} else if (changed === 'carbs') {
			const remaining = 100 - carbsPct;
			const oldOther = proteinPct + fatPct || 1;
			proteinPct = Math.round((proteinPct / oldOther) * remaining);
			fatPct = 100 - proteinPct - carbsPct;
		} else {
			const remaining = 100 - fatPct;
			const oldOther = proteinPct + carbsPct || 1;
			proteinPct = Math.round((proteinPct / oldOther) * remaining);
			carbsPct = 100 - proteinPct - fatPct;
		}
	}

	let items = $derived(meals.flatMap(m => m.items));

	let totals = $derived(
		items.reduce(
			(acc, item) => ({
				cal: round1(acc.cal + item.cal),
				protein: round1(acc.protein + item.protein),
				fat: round1(acc.fat + item.fat),
				carbs: round1(acc.carbs + item.carbs),
				fiber: round1(acc.fiber + item.fiber)
			}),
			{ cal: 0, protein: 0, fat: 0, carbs: 0, fiber: 0 }
		)
	);

	let remaining = $derived(Math.max(0, Math.round(goals.cal - totals.cal)));

	/* Progress ring calculations */
	const ringRadius = 54;
	const ringCircumference = 2 * Math.PI * ringRadius;
	let ringOffset = $derived(() => {
		const progress = Math.min(totals.cal / goals.cal, 1);
		return ringCircumference - (progress * ringCircumference);
	});

	/* Meal icons to cycle through */
	const mealIcons = ['local_cafe', 'breakfast_dining', 'lunch_dining', 'dinner_dining', 'restaurant', 'bakery_dining'];
	const mealColors = ['primary', 'secondary', 'tertiary', 'primary', 'secondary', 'tertiary'];

	/* Food category icons */
	const foodIcons = {
		default: 'restaurant',
		coffee: 'coffee',
		tea: 'emoji_food_beverage',
		egg: 'egg_alt',
		chicken: 'kebab_dining',
		meat: 'kebab_dining',
		beef: 'kebab_dining',
		mutton: 'kebab_dining',
		fish: 'set_meal',
		prawn: 'set_meal',
		rice: 'rice_bowl',
		bread: 'bakery_dining',
		roti: 'bakery_dining',
		naan: 'bakery_dining',
		milk: 'water_drop',
		curd: 'soup_kitchen',
		yogurt: 'soup_kitchen',
		cheese: 'local_pizza',
		paneer: 'local_pizza',
		fruit: 'eco',
		apple: 'eco',
		banana: 'eco',
		mango: 'eco',
		pizza: 'local_pizza',
		protein: 'fitness_center',
		whey: 'fitness_center',
		dal: 'soup_kitchen',
		soup: 'soup_kitchen',
		salad: 'eco',
		vegetable: 'eco',
		aloo: 'eco',
		palak: 'eco',
		water: 'water_drop',
		drink: 'local_drink',
		juice: 'local_drink',
		cake: 'cake',
		sweet: 'cake',
		icecream: 'icecream'
	};

	function getFoodIcon(item) {
		// Use vessel icon if item was logged with a vessel unit
		if (item.unit && VESSEL_ICONS[item.unit]) return VESSEL_ICONS[item.unit];
		const lower = (item.name || '').toLowerCase();
		for (const [key, icon] of Object.entries(foodIcons)) {
			if (key !== 'default' && lower.includes(key)) return icon;
		}
		return foodIcons.default;
	}

	onMount(async () => {
		loadProfile();
		await seedIfEmpty(SEED_FOODS);
		await cleanupBadAliases();
		await loadTodaysMeals();
		dbCount = (await getAllFoods()).length;

		/* Check for onboarding or calibration prompt */
		const onboarded = localStorage.getItem('iatethis_onboarded');
		const savedProfile = localStorage.getItem('iatethis_profile');
		const dismissedCalibrate = localStorage.getItem('iatethis_calibrate_dismissed');

		if (!onboarded && !savedProfile && meals.length === 0) {
			showOnboarding = true;
			onboardingStep = 1;
		} else if (!profileCalibrated && !dismissedCalibrate) {
			showCalibrateBanner = true;
		}

		const savedTheme = localStorage.getItem('theme');
		if (savedTheme) {
			theme = savedTheme;
			document.documentElement.setAttribute('data-theme', theme);
		}

		/* Check OAuth callback params and Google Health sync status */
		const params = new URLSearchParams(window.location.search);
		const healthParam = params.get('health');
		const healthReason = params.get('reason');
		if (healthParam) {
			activeTab = 'profile';
			if (healthParam === 'connected') {
				healthMessage = 'Google Health connected!';
			} else if (healthParam === 'not_configured') {
				healthError = 'Add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET to .env or Cloudflare secrets.';
			} else {
				healthError = `Google Health connection failed (${healthReason || 'cancelled'}).`;
			}
			const cleanUrl = window.location.pathname + window.location.hash;
			window.history.replaceState({}, '', cleanUrl);
		}

		await refreshHealthStatus();
		if (healthParam === 'connected' && healthConnected) {
			void syncMealsToHealth();
		}

		const handleOnlineSync = () => {
			if (healthConnected) {
				void syncMealsToHealth();
			}
		};
		window.addEventListener('online', handleOnlineSync);

		/* Check Web Speech API support */
		if (typeof window !== 'undefined') {
			const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
			if (SpeechRecognition) {
				speechSupported = true;
			}
		}

		/* Listen for PWA install prompt */
		window.addEventListener('beforeinstallprompt', (e) => {
			e.preventDefault();
			deferredPrompt = e;
			
			// Only show if they haven't dismissed it and they have logged at least one meal
			const dismissed = localStorage.getItem('iatethis_install_dismissed');
			if (!dismissed && meals.length > 0) {
				showInstallBanner = true;
			}
		});
		return () => {
			window.removeEventListener('online', handleOnlineSync);
			if (speechRecognition) {
				try { speechRecognition.stop(); } catch (_) {}
			}
		};
	});

	async function triggerInstall() {
		if (!deferredPrompt) return;
		showInstallBanner = false;
		deferredPrompt.prompt();
		const { outcome } = await deferredPrompt.userChoice;
		if (outcome === 'accepted') {
			console.log('User accepted the A2HS prompt');
		}
		deferredPrompt = null;
	}

	function dismissInstall() {
		showInstallBanner = false;
		localStorage.setItem('iatethis_install_dismissed', 'true');
	}

	function toggleTheme() {
		theme = theme === 'dark' ? 'light' : 'dark';
		localStorage.setItem('theme', theme);
		document.documentElement.setAttribute('data-theme', theme);
	}

	async function loadTodaysMeals() {
		meals = await getTodaysMeals();
	}

	async function switchTab(tab) {
		if (isListening && speechRecognition) {
			try { speechRecognition.stop(); } catch (_) {}
			isListening = false;
		}
		activeTab = tab;
		if (tab === 'log') {
			await loadLogData();
		}
		if (tab === 'insights') {
			insightsMeals = await getMealsForDays(7);
		allMeals = await getAllMeals();
		}
		if (tab === 'profile') {
			await refreshHealthStatus();
		}
	}

	/** @param {number} clientX */
	function pointerToNavPos(clientX) {
		if (!navTrackEl) return 0;
		const rect = navTrackEl.getBoundingClientRect();
		if (rect.width <= 0) return 0;
		const slotWidth = rect.width / NAV_TABS.length;
		const raw = (clientX - rect.left - slotWidth * 0.5) / slotWidth;
		const maxIdx = NAV_TABS.length - 1;
		/* Rubber-band slightly past the outer slots */
		if (raw < 0) return -Math.min(0.18, Math.abs(raw) * 0.25);
		if (raw > maxIdx) return maxIdx + Math.min(0.18, (raw - maxIdx) * 0.25);
		return raw;
	}

	/** @param {PointerEvent} e */
	function handleNavGlintMove(e) {
		if (e.pointerType !== 'mouse' || prefersReducedMotion.current) return;
		const rect = /** @type {HTMLElement} */ (e.currentTarget).getBoundingClientRect();
		navGlint = { visible: true, x: e.clientX - rect.left };
	}

	/** @param {PointerEvent} e */
	function handleNavPointerDown(e) {
		if (e.button !== 0 && e.pointerType === 'mouse') return;
		navDragPointerId = e.pointerId;
		navDragStartX = e.clientX;
		isNavPressed = true;
		if (!prefersReducedMotion.current) {
			navSwell.target = 1.05;
		}
	}

	/** @param {PointerEvent} e */
	function handleNavTrackMove(e) {
		if (navDragPointerId !== e.pointerId || !navTrackEl) return;
		const moved = Math.abs(e.clientX - navDragStartX);
		if (!isNavDragging && moved > 8 && !prefersReducedMotion.current) {
			isNavDragging = true;
			try { navTrackEl.setPointerCapture(e.pointerId); } catch (_) {}
		}
		if (isNavDragging) {
			navLens.set(pointerToNavPos(e.clientX), { instant: true });
		}
	}

	/**
	 * @param {PointerEvent} e
	 * @param {boolean} shouldCommit
	 */
	function finishNavPointer(e, shouldCommit) {
		if (navDragPointerId !== e.pointerId) return;
		const wasDragging = isNavDragging;
		isNavPressed = false;
		isNavDragging = false;
		navDragPointerId = null;
		navSwell.set(1, prefersReducedMotion.current ? { instant: true } : undefined);
		if (navTrackEl) {
			try {
				if (navTrackEl.hasPointerCapture(e.pointerId)) {
					navTrackEl.releasePointerCapture(e.pointerId);
				}
			} catch (_) {}
		}
		if (wasDragging) {
			suppressNextNavClick = true;
			setTimeout(() => { suppressNextNavClick = false; }, 100);
			if (shouldCommit) {
				const targetIdx = Math.max(0, Math.min(NAV_TABS.length - 1, Math.round(pointerToNavPos(e.clientX))));
				const targetTab = NAV_TABS[targetIdx];
				if (targetTab && targetTab.id !== activeTab) {
					switchTab(targetTab.id);
				} else {
					navLens.set(targetIdx, prefersReducedMotion.current ? { instant: true } : undefined);
				}
			} else {
				const idx = NAV_TABS.findIndex(t => t.id === activeTab);
				navLens.set(Math.max(0, idx), prefersReducedMotion.current ? { instant: true } : undefined);
			}
		}
	}

	/** @param {string} tabId */
	function handleNavClick(tabId) {
		if (suppressNextNavClick) return;
		switchTab(tabId);
	}

	async function loadLogData() {
		recentMeals = await getAllMeals();
		frequentFoods = await getFrequentFoods(6);
	}

	let logDays = $derived.by(() => {
		const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
		const days = [];
		const now = new Date();
		for (let i = 6; i >= 0; i--) {
			const d = new Date(now);
			d.setDate(d.getDate() - i);
			const dateStr = getLocalDateStr(d);
			const dayMeals = recentMeals.filter(m => (m.date || getLocalDateStr(new Date(m.logged_at))) === dateStr);
			const allItems = dayMeals.flatMap(m => m.items);
			const totalCal = allItems.reduce((s, item) => s + (item.cal || 0), 0);
			const totalProtein = allItems.reduce((s, item) => s + (item.protein || 0), 0);
			const totalCarbs = allItems.reduce((s, item) => s + (item.carbs || 0), 0);
			const totalFat = allItems.reduce((s, item) => s + (item.fat || 0), 0);
			
			const isToday = i === 0;
			const isYesterday = i === 1;
			let label = d.toLocaleDateString('en-IN', { weekday: 'long' });
			if (isToday) label = 'Today';
			if (isYesterday) label = 'Yesterday';
			
			days.push({
				date: dateStr,
				dayShort: dayNames[d.getDay()],
				dayNum: d.getDate(),
				label,
				formattedDate: d.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' }),
				isToday,
				isFuture: false,
				totalCal: Math.round(totalCal),
				totalProtein: Math.round(totalProtein),
				totalCarbs: Math.round(totalCarbs),
				totalFat: Math.round(totalFat),
				meals: dayMeals,
				hasData: totalCal > 0
			});
		}
		return days;
	});

	function toggleDayExpand(dateStr) {
		expandedDate = expandedDate === dateStr ? null : dateStr;
		/* Scroll the matching day card into view after a tick so the DOM updates first */
		if (expandedDate) {
			requestAnimationFrame(() => {
				const card = document.querySelector(`.day-card[data-date="${dateStr}"]`);
				if (card) card.scrollIntoView({ behavior: 'smooth', block: 'center' });
			});
		}
	}

	/* ---- Month calendar view ---- */
	let calendarView = $state(false); // false = week strip, true = month grid
	let calMonth = $state(new Date()); // any date inside the displayed month

	let monthDayMap = $derived.by(() => {
		/** @type {Record<string, any>} */
		const map = {};
		for (const meal of recentMeals) {
			const date = meal.date || getLocalDateStr(new Date(meal.logged_at));
			if (!map[date]) map[date] = { cal: 0, protein: 0, carbs: 0, fat: 0, fiber: 0 };
			for (const item of meal.items) {
				map[date].cal += item.cal || 0;
				map[date].protein += item.protein || 0;
				map[date].carbs += item.carbs || 0;
				map[date].fat += item.fat || 0;
				map[date].fiber += item.fiber || 0;
			}
		}
		return map;
	});

	let monthLabel = $derived(calMonth.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' }));

	let calendarCells = $derived.by(() => {
		const y = calMonth.getFullYear();
		const mo = calMonth.getMonth();
		const startBlanks = new Date(y, mo, 1).getDay();
		const numDays = new Date(y, mo + 1, 0).getDate();
		const todayStr = getLocalDateStr();
		const cells = [];
		for (let i = 0; i < startBlanks; i++) cells.push(null);
		for (let d = 1; d <= numDays; d++) {
			const dateStr = getLocalDateStr(new Date(y, mo, d));
			cells.push({ dateStr, dayNum: d, totals: monthDayMap[dateStr] || null, isToday: dateStr === todayStr });
		}
		return cells;
	});

	let selectedDayMeals = $derived(
		expandedDate ? recentMeals.filter(m => (m.date || getLocalDateStr(new Date(m.logged_at))) === expandedDate) : []
	);

	function selectedDayLabel() {
		if (!expandedDate) return '';
		const now = new Date();
		if (expandedDate === getLocalDateStr(now)) return 'Today';
		const yest = new Date(now); yest.setDate(yest.getDate() - 1);
		if (expandedDate === getLocalDateStr(yest)) return 'Yesterday';
		return new Date(expandedDate).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });
	}

	function calTier(/** @type {string} */ dateStr) {
		const d = monthDayMap[dateStr];
		if (!d || d.cal <= 0) return '';
		const r = d.cal / goals.cal;
		if (r >= 1) return 'over';
		if (r >= 0.8) return 'near';
		return 'ok';
	}

	function prevMonth() { calMonth = new Date(calMonth.getFullYear(), calMonth.getMonth() - 1, 1); }
	function nextMonth() { calMonth = new Date(calMonth.getFullYear(), calMonth.getMonth() + 1, 1); }
	function goToday() { calMonth = new Date(); expandedDate = getLocalDateStr(); }

	async function handleSearch() {
		const q = searchQuery.trim();
		if (!q) {
			searchResults = [];
			return;
		}
		searching = true;
		searchResults = await searchFoods(q);
		searching = false;
	}

	function formatDate(dateStr) {
		const d = new Date(dateStr);
		const now = new Date();
		const todayStr = getLocalDateStr(now);
		const yesterdayDate = new Date(now);
		yesterdayDate.setDate(yesterdayDate.getDate() - 1);
		const yesterdayStr = getLocalDateStr(yesterdayDate);
		const mealDate = dateStr.includes('T') ? getLocalDateStr(new Date(dateStr)) : dateStr;

		if (mealDate === todayStr) return 'Today';
		if (mealDate === yesterdayStr) return 'Yesterday';
		return new Date(dateStr).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
	}

	function formatTime(dateStr) {
		return new Date(dateStr).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true });
	}

	/* Group meals by date for the log view */
	let groupedMeals = $derived.by(() => {
		const groups = {};
		for (const meal of recentMeals) {
			const date = meal.date || getLocalDateStr(new Date(meal.logged_at));
			if (!groups[date]) groups[date] = [];
			groups[date].push(meal);
		}
		return Object.entries(groups).sort((a, b) => b[0].localeCompare(a[0]));
	});

	function toggleVoiceInput() {
		if (isListening) {
			if (speechRecognition) {
				try { speechRecognition.stop(); } catch (_) {}
			}
			isListening = false;
			return;
		}

		const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
		if (!SpeechRecognition) return;

		try {
			speechRecognition = new SpeechRecognition();
			speechRecognition.continuous = false;
			speechRecognition.interimResults = true;
			speechRecognition.lang = navigator.language || 'en-US';

			speechRecognition.onstart = () => {
				isListening = true;
				status = null;
			};

			speechRecognition.onresult = (event) => {
				let transcript = '';
				for (let i = 0; i < event.results.length; i++) {
					transcript += event.results[i][0].transcript;
				}
				input = transcript;
			};

			speechRecognition.onerror = (event) => {
				isListening = false;
				if (event.error !== 'no-speech') {
					console.warn('Speech recognition warning:', event.error);
				}
			};

			speechRecognition.onend = () => {
				isListening = false;
			};

			speechRecognition.start();
		} catch (err) {
			console.error('Speech recognition start failed:', err);
			isListening = false;
		}
	}

	async function handleSubmit() {
		if (isListening && speechRecognition) {
			try { speechRecognition.stop(); } catch (_) {}
			isListening = false;
		}
		if (!input.trim() || loading) return;

		loading = true;
		const rawInput = input;

		const parsed = parseInput(input);
		if (parsed.length === 0) {
			status = { type: 'error', message: 'could not parse input' };
			loading = false;
			return;
		}

		await resolveItems(parsed, [], [], rawInput);
	}

	/**
	 * Resolve parsed items one by one — if a food is ambiguous, show the picker
	 * and pause. The picker callback resumes by calling this function with
	 * the remaining items.
	 */
	async function resolveItems(remaining, resolvedSoFar, missedSoFar, rawInput) {
		const resolvedItems = [...resolvedSoFar];
		const missed = [...missedSoFar];

		for (let idx = 0; idx < remaining.length; idx++) {
			const item = remaining[idx];
			try {
				let result = await findFood(item.name);
				let source = 'local';

				// Ambiguous — show food picker and pause
				if (result && result.ambiguous) {
					foodPicker = {
						query: item.name,
						parsedItem: item,
						candidates: result.candidates,
						resolvedItems,
						missed,
						rawInput,
						remainingParsed: remaining.slice(idx + 1)
					};
					foodPickerAnimating = true;
					loading = false;
					input = '';
					return; // pause — picker callback will resume
				}

				let food = result;

				if (!food) {
					status = { type: 'loading', message: `analyzing ${item.name}...` };
					try {
						const res = await fetch('/api/lookup', {
							method: 'POST',
							headers: { 'Content-Type': 'application/json' },
							body: JSON.stringify({ food: item.name })
						});

						if (!res.ok) {
							/* already retried server side, so quota really is spent */
							const err = await res.json().catch(() => ({}));
							if (err.temporary) {
								status = { type: 'error', message: `AI is busy right now — could not look up "${item.name}". Try again in a minute.` };
								loading = false;
								return;
							}
							missed.push(item.name);
							continue;
						}

						food = await res.json();
						food.id = await saveFood(food);
						source = food.source || 'ai';
						dbCount = (await getAllFoods()).length;
					} catch (e) {
						if (!navigator.onLine) {
							status = { type: 'error', message: `You are offline! Connect just once to learn "${item.name}". After that, you can log it offline forever.` };
							loading = false;
							return;
						}
						missed.push(item.name);
						continue;
					}
				}

				if (!food || !food.per_100g) {
					missed.push(item.name);
					continue;
				}

				resolvedItems.push({ parsedItem: item, food, source });
			} catch (err) {
				missed.push(item.name);
			}
		}

		if (missed.length > 0) {
			status = { type: 'error', message: 'missed: ' + missed.join(', ') };
		} else {
			status = null;
		}

		if (resolvedItems.length === 0) {
			loading = false;
			return;
		}

		// Check if any items need size disambiguation
		const firstIdx = resolvedItems.findIndex(r => hasAmbiguousUnit(r.parsedItem));

		if (firstIdx >= 0) {
			sizePicker = { items: resolvedItems, currentIdx: firstIdx, rawInput, pickedSizes: {} };
			sizePickerAnimating = true;
			loading = false;
			input = '';
			return;
		}

		// No ambiguous items — log directly
		await logResolvedItems(resolvedItems, rawInput, {});
		input = '';
		loading = false;
	}

	/** Handle food picker selection — user picked a specific food */
	async function pickFood(food) {
		if (!foodPicker) return;
		const { parsedItem, resolvedItems, missed, rawInput, remainingParsed } = foodPicker;

		foodPickerAnimating = false;
		await new Promise(r => setTimeout(r, 150));

		resolvedItems.push({ parsedItem, food, source: 'local' });

		foodPicker = null;
		loading = true;

		// Resume resolving remaining items
		await resolveItems(remainingParsed, resolvedItems, missed, rawInput);
	}

	/** Handle "just X?" — look up the raw query via Gemini */
	async function pickFoodGeneric() {
		if (!foodPicker) return;
		const { query, parsedItem, resolvedItems, missed, rawInput, remainingParsed } = foodPicker;

		foodPickerAnimating = false;
		await new Promise(r => setTimeout(r, 150));
		foodPicker = null;
		loading = true;
		status = { type: 'loading', message: `analyzing ${query}...` };

		try {
			const res = await fetch('/api/lookup', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ food: query })
			});

			if (res.ok) {
				let food = await res.json();
				food.id = await saveFood(food);
				dbCount = (await getAllFoods()).length;
				resolvedItems.push({ parsedItem, food, source: food.source || 'ai' });
			} else {
				missed.push(query);
			}
		} catch (e) {
			if (!navigator.onLine) {
				status = { type: 'error', message: `You are offline! Connect just once to learn "${query}". After that, you can log it offline forever.` };
				loading = false;
				return;
			}
			missed.push(query);
		}

		await resolveItems(remainingParsed, resolvedItems, missed, rawInput);
	}

	/** Dismiss food picker (fall back to Gemini) */
	function dismissFoodPicker() {
		if (!foodPicker) return;
		pickFoodGeneric();
	}

	/** Log resolved items (with vessel sizes from picker) */
	async function logResolvedItems(resolvedItems, rawInput, pickedSizes = {}) {
		const newItems = [];
		for (let i = 0; i < resolvedItems.length; i++) {
			const { parsedItem, food, source } = resolvedItems[i];
			const vesselSize = hasAmbiguousUnit(parsedItem) ? (pickedSizes[i] || 'medium') : null;
			const grams = toGrams(parsedItem, food, vesselSize);
			const macros = food.per_100g;
			const factor = grams / 100;

			newItems.push({
				name: food.name,
				qty: parsedItem.qty,
				unit: parsedItem.unit,
				qty_g: Math.round(grams),
				cal: round1((macros.cal || 0) * factor),
				protein: round1((macros.protein || 0) * factor),
				fat: round1((macros.fat || 0) * factor),
				carbs: round1((macros.carbs || 0) * factor),
				fiber: round1((macros.fiber || 0) * factor),
				icon: food.icon,
				source
			});

			if (food.id) await bumpUsage(food.id);
		}

		if (newItems.length > 0) {
			const loggedAt = new Date().toISOString();
			const mealId = await logMeal(newItems, rawInput);
			await loadTodaysMeals();
			healthPendingCount = (await getUnsyncedMeals(7)).length;
			if (healthConnected) {
				void syncMealsToHealth([{ id: mealId, logged_at: loggedAt, items: newItems }]);
			}

			const dismissed = localStorage.getItem('iatethis_install_dismissed');
			if (deferredPrompt && !dismissed) {
				showInstallBanner = true;
			}
		}
	}

	/** Handle size picker selection */
	async function pickVesselSize(size) {
		if (!sizePicker) return;
		const { items, currentIdx, rawInput, pickedSizes } = sizePicker;
		
		// Store this pick
		pickedSizes[currentIdx] = size;
		
		// Find next ambiguous item that hasn't been picked yet
		let nextIdx = -1;
		for (let i = currentIdx + 1; i < items.length; i++) {
			if (hasAmbiguousUnit(items[i].parsedItem) && !pickedSizes[i]) {
				nextIdx = i;
				break;
			}
		}

		if (nextIdx >= 0) {
			// More items to disambiguate — animate transition
			sizePickerAnimating = false;
			await new Promise(r => setTimeout(r, 150));
			sizePicker = { ...sizePicker, currentIdx: nextIdx, pickedSizes };
			sizePickerAnimating = true;
		} else {
			// All done — log everything
			sizePickerAnimating = false;
			await new Promise(r => setTimeout(r, 150));
			await logResolvedItems(items, rawInput, pickedSizes);
			sizePicker = null;
			status = null;
		}
	}

	/** Dismiss size picker (use medium for remaining) */
	function dismissSizePicker() {
		if (!sizePicker) return;
		const { items, rawInput, pickedSizes } = sizePicker;
		sizePicker = null;
		sizePickerAnimating = false;
		logResolvedItems(items, rawInput, pickedSizes);
		status = null;
	}

	async function deleteMealEntry(id) {
		const removedPoints = await deleteMeal(id);
		await loadTodaysMeals();
		/* Also refresh log data if on log tab */
		if (activeTab === 'log') {
			await loadLogData();
		}
		if (removedPoints?.length) {
			void deleteHealthPoints(removedPoints);
		}
	}

	async function deleteSingleItem(mealId, itemIdx) {
		const key = `${mealId}:${itemIdx}`;
		if (removingItems.has(key)) return;
		removingItems = new Set([...removingItems, key]);
		// let the exit transition play before the row leaves the DOM
		await new Promise((r) => setTimeout(r, 200));
		removingItems.delete(key);
		removingItems = new Set(removingItems);
		const removedPoints = await deleteMealItem(mealId, itemIdx);
		await loadTodaysMeals();
		/* Also refresh log data if on log tab */
		if (activeTab === 'log') {
			await loadLogData();
		}
		if (removedPoints?.length) {
			void deleteHealthPoints(removedPoints);
		}
	}

	async function clearAll() {
		const removedPoints = await clearTodaysMeals();
		await loadTodaysMeals();
		status = null;
		if (removedPoints?.length) {
			void deleteHealthPoints(removedPoints);
		}
	}

	function round1(n) {
		return Math.round(n * 10) / 10;
	}

	function handleKeydown(e) {
		if (e.key === 'Enter' && !sizePicker && !foodPicker) handleSubmit();
	}

	function formatQty(item) {
		if (item.qty !== undefined) {
			if (item.unit === 'serving') {
				const label = item.qty === 1 ? 'serving' : 'servings';
				return item.qty_g ? `${item.qty} ${label} · ${item.qty_g}g` : `${item.qty} ${label}`;
			}
			const unit = item.unit === 'piece' ? '' : item.unit;
			return `${item.qty}${unit ? ' ' + unit : ''}`;
		}
		return `${item.qty_g}g`;
	}
</script>

<div class="app-layout">
	<!-- Top App Bar -->
	<header class="header">
		<div class="header-left">
			<button class="icon-btn" style="color: var(--on-surface-variant);" onclick={() => isDrawerOpen = true} aria-label="Open sidebar menu">
				<span class="material-symbols-outlined">menu</span>
			</button>
			<h1>iatethis</h1>
		</div>
		<div class="header-right">
			<button class="icon-btn" style="color: var(--tertiary);" onclick={toggleTheme} aria-label="Toggle theme">
				<span class="material-symbols-outlined" style="font-variation-settings: 'FILL' 1;">
					{theme === 'dark' ? 'wb_sunny' : 'dark_mode'}
				</span>
			</button>
		</div>
	</header>

	<!-- DRAWER MENU -->
	{#if isDrawerOpen}
		<!-- svelte-ignore a11y_click_events_have_key_events -->
		<!-- svelte-ignore a11y_no_static_element_interactions -->
		<div class="drawer-overlay" transition:fade={{ duration: 200 }} onclick={() => isDrawerOpen = false}></div>
		<div class="drawer" transition:fly={{ x: -320, duration: 300, easing: cubicOut }}>
			<div class="drawer-header">
				<h2 class="drawer-title">iatethis</h2>
				<button class="icon-btn" onclick={() => isDrawerOpen = false} aria-label="Close sidebar menu">
					<span class="material-symbols-outlined">close</span>
				</button>
			</div>
			
			<div class="drawer-content">
				<div class="drawer-section">
					<p class="drawer-section-title">About</p>
					<p class="drawer-text">
						An insanely fast food tracker built with Svelte 5 and IndexedDB. It learns your foods the first time, then works completely offline forever.
					</p>
				</div>

				<div class="drawer-section">
					<p class="drawer-section-title">Links</p>
					<a href="https://prateekpunetha.dev" class="drawer-link">
						<span class="material-symbols-outlined">code</span>
						<span>Developer Info</span>
					</a>
					<a href="https://github.com/prateekpunetha/iatethis" target="_blank" class="drawer-link">
						<span class="material-symbols-outlined">terminal</span>
						<span>GitHub Repo</span>
					</a>
				</div>
			</div>
		</div>
	{/if}

	<!-- DAILY TAB -->
	{#if activeTab === 'daily'}
	<main class="main-content">
		<!-- Progress Ring -->
		<section class="ring-section">
			<div class="ring-container">
				<svg class="ring-svg" viewBox="0 0 120 120">
					<circle
						class="ring-track"
						cx="60" cy="60" r={ringRadius}
					></circle>
					<circle
						class="ring-progress"
						cx="60" cy="60" r={ringRadius}
						stroke-dasharray={ringCircumference}
						stroke-dashoffset={ringOffset()}
					></circle>
				</svg>
				<div class="ring-center">
					<span class="ring-label">Remaining</span>
					<span class="ring-value">{remaining.toLocaleString()}</span>
					<span class="ring-unit">kcal</span>
				</div>
			</div>
			<div class="ring-summary">
				<div class="ring-summary-item">
					<span class="ring-summary-label">Goal</span>
					<span class="ring-summary-value">{goals.cal.toLocaleString()}</span>
				</div>
				<div class="ring-summary-divider"></div>
				<div class="ring-summary-item">
					<span class="ring-summary-label">Food</span>
					<span class="ring-summary-value">{Math.round(totals.cal).toLocaleString()}</span>
				</div>
			</div>
		</section>

		{#if showCalibrateBanner}
			<div class="calibrate-banner" transition:fade={{ duration: 200 }}>
				<div class="calibrate-banner-left">
					<span class="material-symbols-outlined calibrate-banner-icon">tune</span>
					<div class="calibrate-banner-text">
						<span class="calibrate-banner-title">Set your daily targets</span>
						<span class="calibrate-banner-sub">Calculated from your height, weight & activity</span>
					</div>
				</div>
				<div class="calibrate-banner-right">
					<button type="button" class="calibrate-action-btn" onclick={openCalibrationWizard}>Set Targets</button>
					<button type="button" class="calibrate-dismiss-btn" onclick={dismissCalibrateBanner} aria-label="Dismiss banner">
						<span class="material-symbols-outlined" style="font-size: 18px;">close</span>
					</button>
				</div>
			</div>
		{/if}

		<!-- Macro Cards Grid -->
		<section class="macro-grid">
			<div class="macro-card protein">
				<div class="macro-card-header">
					<span class="macro-card-label">Protein</span>
					<span class="material-symbols-outlined macro-card-icon">fitness_center</span>
				</div>
				<div class="macro-card-value">
					<span class="macro-card-number">{Math.round(totals.protein)}</span>
					<span class="macro-card-goal">/ {goals.protein}g</span>
				</div>
				<div class="macro-bar-track">
					<div class="macro-bar-fill" style="transform: scaleX({Math.min(100, (totals.protein / goals.protein) * 100) / 100});"></div>
				</div>
			</div>

			<div class="macro-card carbs">
				<div class="macro-card-header">
					<span class="macro-card-label">Carbs</span>
					<span class="material-symbols-outlined macro-card-icon">bolt</span>
				</div>
				<div class="macro-card-value">
					<span class="macro-card-number">{Math.round(totals.carbs)}</span>
					<span class="macro-card-goal">/ {goals.carbs}g</span>
				</div>
				<div class="macro-bar-track">
					<div class="macro-bar-fill" style="transform: scaleX({Math.min(100, (totals.carbs / goals.carbs) * 100) / 100});"></div>
				</div>
			</div>

			<div class="macro-card fat">
				<div class="macro-card-header">
					<span class="macro-card-label">Fat</span>
					<span class="material-symbols-outlined macro-card-icon">water_drop</span>
				</div>
				<div class="macro-card-value">
					<span class="macro-card-number">{Math.round(totals.fat)}</span>
					<span class="macro-card-goal">/ {goals.fat}g</span>
				</div>
				<div class="macro-bar-track">
					<div class="macro-bar-fill" style="transform: scaleX({Math.min(100, (totals.fat / goals.fat) * 100) / 100});"></div>
				</div>
			</div>

			<div class="macro-card fiber">
				<div class="macro-card-header">
					<span class="macro-card-label">Fiber</span>
					<span class="material-symbols-outlined macro-card-icon">grass</span>
				</div>
				<div class="macro-card-value">
					<span class="macro-card-number">{Math.round(totals.fiber)}</span>
					<span class="macro-card-goal">/ {goals.fiber}g</span>
				</div>
				<div class="macro-bar-track">
					<div class="macro-bar-fill" style="transform: scaleX({Math.min(100, (totals.fiber / goals.fiber) * 100) / 100});"></div>
				</div>
			</div>
		</section>

		<!-- Chat Input -->
		<section class="chat-input-section">
			{#if status}
				<div class="status-bar {status.type}">{status.message}</div>
			{/if}
			<div class="glass-input" class:glass-input-listening={isListening}>
				<input
					type="text"
					bind:value={input}
					onkeydown={handleKeydown}
					placeholder={isListening ? 'Listening... speak your meal' : '2 eggs, a cup of rice and dal...'}
					aria-label="What did you eat?"
					disabled={loading}
				/>
				{#if speechSupported}
					<button
						type="button"
						class="mic-btn"
						class:listening={isListening}
						onclick={toggleVoiceInput}
						aria-label={isListening ? 'Stop voice recording' : 'Voice input'}
						disabled={loading}
					>
						<span class="material-symbols-outlined">{isListening ? 'mic' : 'mic_none'}</span>
					</button>
				{/if}
				<button class="send-btn" onclick={handleSubmit} disabled={loading || !input.trim()} aria-label={loading ? 'Analyzing' : 'Log food'}>
					{#if loading}
						<span class="material-symbols-outlined send-spinner">progress_activity</span>
					{:else}
						<span class="material-symbols-outlined">send</span>
					{/if}
				</button>
			</div>
			{#if sizePicker}
				{@const current = sizePicker.items[sizePicker.currentIdx]}
				{@const unitKey = current.parsedItem.unit}
				{@const sizes = VESSEL_SIZES[unitKey] || VESSEL_SIZES.bowl}
				{@const icon = VESSEL_ICONS[unitKey] || 'soup_kitchen'}
				<div class="size-picker" class:size-picker-visible={sizePickerAnimating}>
					<div class="size-picker-header">
						<span class="size-picker-label">How much <strong>{current.food.name}</strong>?</span>
						<button class="size-picker-dismiss" onclick={dismissSizePicker} aria-label="Skip, use medium">
							<span class="material-symbols-outlined">close</span>
						</button>
					</div>
					<div class="size-picker-options">
						{#each [['small', sizes.small], ['medium', sizes.medium], ['large', sizes.large]] as [sizeKey, grams], i}
							<button
								class="size-option"
								class:size-option-default={sizeKey === 'medium'}
								style="animation-delay: {i * 80}ms"
								onclick={() => pickVesselSize(sizeKey)}
							>
								<span
									class="material-symbols-outlined size-option-icon"
									style="font-size: {20 + i * 8}px"
								>{icon}</span>
								<span class="size-option-label">{sizeKey}</span>
								<span class="size-option-grams">~{grams}g</span>
							</button>
						{/each}
					</div>
				</div>
			{/if}
			{#if foodPicker}
				<div class="size-picker" class:size-picker-visible={foodPickerAnimating}>
					<div class="size-picker-header">
						<span class="size-picker-label">Which <strong>{foodPicker.query}</strong>?</span>
						<button class="size-picker-dismiss" onclick={dismissFoodPicker} aria-label="Skip, look up online">
							<span class="material-symbols-outlined">close</span>
						</button>
					</div>
					<div class="food-picker-options">
						{#each foodPicker.candidates as candidate, i}
							<button
								class="food-pick-option"
								style="animation-delay: {i * 80}ms"
								onclick={() => pickFood(candidate)}
							>
								<span class="food-pick-name">{candidate.name}</span>
								<span class="food-pick-cal">{candidate.per_100g.cal} kcal/100g</span>
							</button>
						{/each}
						<button
							class="food-pick-option food-pick-generic"
							style="animation-delay: {foodPicker.candidates.length * 80}ms"
							onclick={pickFoodGeneric}
						>
							<span class="food-pick-name">just {foodPicker.query}?</span>
							<span class="food-pick-cal">look up online</span>
						</button>
					</div>
				</div>
			{/if}
		</section>

		<!-- Today's Log -->
		{#if meals.length > 0}
			<section class="fitbit-card">
				<!-- Top Pill Header (like Fitbit Sleep pill) -->
				<div class="fitbit-card-top">
					<div class="fitbit-pill">
						<span class="material-symbols-outlined fitbit-pill-icon">restaurant</span>
						<span>Nutrition</span>
					</div>
					{#if summaryText && !summaryLoading}
						<button class="fitbit-refresh-btn" onclick={fetchDailySummary} aria-label="Refresh daily briefing">
							<span class="material-symbols-outlined">refresh</span>
						</button>
					{/if}
				</div>

				<!-- Bold Headline + Briefing Text -->
				{#if summaryText || summaryLoading}
					<div class="fitbit-briefing">
						{#if briefingParts.headline}
							<h3 class="fitbit-headline">
								{briefingParts.headline}{#if summaryLoading && !briefingParts.body}<span class="stream-cursor"></span>{/if}
							</h3>
						{/if}
						{#if briefingParts.body}
							<p class="fitbit-body">
								{briefingParts.body}{#if summaryLoading}<span class="stream-cursor"></span>{/if}
							</p>
						{:else if summaryLoading && !briefingParts.headline}
							<p class="fitbit-body loading">
								Analyzing today's nutrition<span class="stream-cursor"></span>
							</p>
						{/if}
					</div>
				{:else if summaryError}
					<p class="fitbit-error">{summaryError}</p>
				{:else}
					<div class="fitbit-prompt">
						<button class="fitbit-generate-btn" onclick={fetchDailySummary}>
							<span class="material-symbols-outlined">notes</span>
							<span>Generate today's brief</span>
						</button>
					</div>
				{/if}

				<!-- Subtle Divider -->
				<div class="fitbit-divider"></div>

				<!-- Today's Food List Header -->
				<div class="fitbit-list-subhead">
					<span class="fitbit-list-title">TODAY'S LOG</span>
					<span class="fitbit-list-count">{meals.reduce((acc, m) => acc + m.items.length, 0)} items</span>
				</div>

				<!-- Today's Food Entries -->
				<div class="log-entries">
					{#each [...meals].reverse() as meal, mealIdx (meal.id)}
						{#each meal.items as item, itemIdx}
							<div class="log-entry {removingItems.has(`${meal.id}:${itemIdx}`) ? 'removing' : ''}" style="animation-delay: {(mealIdx * meal.items.length + itemIdx) * 50}ms">
								<div class="log-entry-left">
									<div class="log-entry-icon" style="color: var(--{mealColors[(mealIdx + itemIdx) % mealColors.length]});">
										<span class="material-symbols-outlined">{getFoodIcon(item)}</span>
									</div>
									<div>
										<div class="log-entry-name">{item.name}</div>
										<div class="log-entry-qty">{formatQty(item)}</div>
									</div>
								</div>
								<div class="log-entry-actions">
									<div class="log-entry-right">
										<div class="log-entry-cal">
											{Math.round(item.cal)} <span class="log-entry-cal-unit">kcal</span>
										</div>
									</div>
									<button class="log-entry-delete" onclick={() => deleteSingleItem(meal.id, itemIdx)} aria-label="Delete item">
										<span class="material-symbols-outlined">close</span>
									</button>
								</div>
							</div>
						{/each}
					{/each}
				</div>
			</section>
		{:else if !loading}
			<section class="empty-state">
				<div class="empty-state-icon">
					<span class="material-symbols-outlined">restaurant</span>
				</div>
				<div class="empty-state-title">What did you eat today?</div>
				<div class="empty-state-hint">Try "200g chicken and 1 cup rice"</div>
			</section>
		{/if}
	</main>
	{/if}

	<!-- LOG TAB -->
	{#if activeTab === 'log'}
	<main class="main-content">
		<!-- Header -->
		<section class="log-history-header">
			<h2 class="text-headline-md">Log History</h2>
			<div class="view-toggle" role="tablist" aria-label="History view">
				<div class="view-toggle-track">
					<span
						class="view-toggle-lens"
						style:transform="translate3d({calendarView ? '100%' : '0%'}, 0, 0)"
						aria-hidden="true"
					></span>
					<button class:on={!calendarView} onclick={() => calendarView = false} role="tab" aria-selected={!calendarView}>Week</button>
					<button class:on={calendarView} onclick={() => calendarView = true} role="tab" aria-selected={calendarView}>Month</button>
				</div>
			</div>
		</section>

		{#if !calendarView}
	<!-- Horizontal Date Picker -->
		<section class="date-picker-scroll">
			{#each logDays as day}
				<button
					class="date-pill {day.isToday ? 'active' : ''} {!day.hasData && !day.isToday ? 'empty' : ''}"
					onclick={() => toggleDayExpand(day.date)}
				>
					<span class="date-pill-day">{day.dayShort}</span>
					<span class="date-pill-num">{day.dayNum}</span>
				</button>
			{/each}
		</section>

		<!-- Day Summary Cards -->
		<section class="day-cards">
			{#each [...logDays].reverse().filter(d => d.hasData) as day, i (day.date)}
				<article
					class="day-card {expandedDate === day.date ? 'expanded' : ''}"
					onclick={() => toggleDayExpand(day.date)}
					data-date={day.date}
					style="animation-delay: {i * 60}ms;"
				>
					<!-- Color indicator -->
					{#if day.totalCal >= goals.cal}
						<div class="day-card-indicator" style="background: var(--tertiary);"></div>
					{:else if day.totalCal >= goals.cal * 0.8}
						<div class="day-card-indicator" style="background: var(--secondary);"></div>
					{:else}
						<div class="day-card-indicator" style="background: var(--outline);"></div>
					{/if}

					<div class="day-card-top">
						<div class="day-card-left">
							<h3 class="day-card-name">{day.label}</h3>
							<p class="day-card-date">{day.formattedDate}</p>
						</div>
						<div class="day-card-right">
							<span class="day-card-cal">{day.totalCal.toLocaleString()}</span>
							<span class="day-card-cal-unit">KCAL</span>
						</div>
					</div>

					<div class="day-card-macros">
						<div class="day-card-macro">
							<span class="day-card-macro-label">PROTEIN</span>
							<div class="day-card-macro-val">
								<span>{day.totalProtein}</span>
								<span class="day-card-macro-unit">g</span>
							</div>
						</div>
						<div class="day-card-macro">
							<span class="day-card-macro-label">CARBS</span>
							<div class="day-card-macro-val">
								<span>{day.totalCarbs}</span>
								<span class="day-card-macro-unit">g</span>
							</div>
						</div>
						<div class="day-card-macro">
							<span class="day-card-macro-label">FAT</span>
							<div class="day-card-macro-val">
								<span>{day.totalFat}</span>
								<span class="day-card-macro-unit">g</span>
							</div>
						</div>
					</div>

					<!-- Expanded food items -->
					<div class="day-card-items-wrap" class:open={expandedDate === day.date}>
						<div class="day-card-items" role="presentation" onclick={(e) => e.stopPropagation()}>
							{#each day.meals as meal}
								{#each meal.items as item, itemIdx}
									<div class="day-card-item {removingItems.has(`${meal.id}:${itemIdx}`) ? 'removing' : ''}">
										<div class="day-card-item-left">
											<span class="material-symbols-outlined" style="font-size: 18px; color: var(--outline);">{getFoodIcon(item)}</span>
											<div>
												<p class="day-card-item-name">{item.name}</p>
												<p class="day-card-item-qty">{formatQty(item)}</p>
											</div>
										</div>
										<div class="day-card-item-right">
											<span class="day-card-item-cal">{Math.round(item.cal)} kcal</span>
											<button class="log-entry-delete" onclick={() => deleteSingleItem(meal.id, itemIdx)} aria-label="Delete item">
												<span class="material-symbols-outlined">close</span>
											</button>
										</div>
									</div>
								{/each}
							{/each}
						</div>
					</div>
				</article>
			{/each}

			{#if logDays.every(d => !d.hasData)}
				<div class="empty-state">
					<div class="empty-state-icon">
						<span class="material-symbols-outlined">history</span>
					</div>
					<div class="empty-state-title">No meals logged yet</div>
					<div class="empty-state-hint">Your food history will appear here</div>
				</div>
			{/if}
		</section>
		{:else}
		<!-- Month Calendar -->
		<section class="cal-header">
			<button class="icon-btn" onclick={prevMonth} aria-label="Previous month">
				<span class="material-symbols-outlined">chevron_left</span>
			</button>
			<button class="cal-month-label" onclick={goToday} title="Jump to today">{monthLabel}</button>
			<button class="icon-btn" onclick={nextMonth} aria-label="Next month">
				<span class="material-symbols-outlined">chevron_right</span>
			</button>
		</section>

		<section class="cal-grid" aria-label="{monthLabel} calendar">
			{#each ['S', 'M', 'T', 'W', 'T', 'F', 'S'] as wd}
				<span class="cal-weekday" aria-hidden="true">{wd}</span>
			{/each}
			{#each calendarCells as cell}
				{#if cell === null}
					<span class="cal-cell cal-blank" aria-hidden="true"></span>
				{:else}
					<button
						class="cal-cell {calTier(cell.dateStr)} {cell.isToday ? 'today' : ''} {expandedDate === cell.dateStr ? 'selected' : ''}"
						onclick={() => expandedDate = expandedDate === cell.dateStr ? null : cell.dateStr}
						aria-label="{cell.dayNum} {monthLabel}{cell.totals ? ', ' + Math.round(cell.totals.cal) + ' kcal' : ''}"
					>
						<span class="cal-cell-num">{cell.dayNum}</span>
						{#if cell.totals && cell.totals.cal > 0}
							<span class="cal-cell-cal">{Math.round(cell.totals.cal)}</span>
						{/if}
					</button>
				{/if}
			{/each}
		</section>

		<!-- Selected day detail -->
		{#if expandedDate && selectedDayMeals.length > 0}
			{@const dayTotals = monthDayMap[expandedDate]}
			<section class="cal-detail">
				<div class="cal-detail-head">
					<div>
						<h3 class="cal-detail-title">{selectedDayLabel()}</h3>
						<p class="cal-detail-sub">{selectedDayMeals.reduce((s, m) => s + m.items.length, 0)} items</p>
					</div>
					<div class="cal-detail-cal">
						<span class="cal-detail-num">{Math.round(dayTotals.cal).toLocaleString()}</span>
						<span class="cal-detail-unit">kcal</span>
					</div>
				</div>
				<div class="day-card-items" role="presentation">
					{#each selectedDayMeals as meal}
						{#each meal.items as item, itemIdx}
							<div class="day-card-item {removingItems.has(`${meal.id}:${itemIdx}`) ? 'removing' : ''}">
								<div class="day-card-item-left">
									<span class="material-symbols-outlined" style="font-size: 18px; color: var(--outline);">{getFoodIcon(item)}</span>
									<div>
										<p class="day-card-item-name">{item.name}</p>
										<p class="day-card-item-qty">{formatQty(item)}</p>
									</div>
								</div>
								<div class="day-card-item-right">
									<span class="day-card-item-cal">{Math.round(item.cal)} kcal</span>
									<button class="log-entry-delete" onclick={() => deleteSingleItem(meal.id, itemIdx)} aria-label="Delete item">
										<span class="material-symbols-outlined">close</span>
									</button>
								</div>
							</div>
						{/each}
					{/each}
				</div>
			</section>
		{:else if expandedDate}
			<section class="empty-state">
				<div class="empty-state-icon">
					<span class="material-symbols-outlined">restaurant</span>
				</div>
				<div class="empty-state-title">Nothing logged this day</div>
			</section>
		{/if}
		{/if}
	</main>

	<!-- FAB for quick add -->
	<button class="fab" onclick={() => switchTab('daily')} aria-label="Quick add food">
		<span class="material-symbols-outlined">add</span>
	</button>
	{/if}

	<!-- INSIGHTS TAB -->
	{#if activeTab === 'insights'}
	<main class="main-content">
		<!-- Header -->
		<section class="insights-header">
			<h2 class="text-headline-md">Weekly Insights</h2>
			<p class="text-body-md" style="color: var(--on-surface-variant);">{insightsData.dateRange}</p>
		</section>

		<!-- Calorie Chart Card -->
		<section class="insights-card">
			<div class="insights-card-top">
				<div>
					<h3 class="insights-card-title">CALORIE INTAKE</h3>
					<p class="insights-card-sub">Avg {insightsData.avgCal.toLocaleString()} kcal / day</p>
				</div>
			</div>
			<div class="bar-chart">
				<div class="bar-chart-y-axis">
					<span>{Math.round(insightsData.maxCal).toLocaleString()}</span>
					<span>{Math.round(insightsData.maxCal / 2).toLocaleString()}</span>
					<span>0</span>
				</div>
				<div class="bar-chart-bars">
					{#each insightsData.days as day, i}
						<div class="bar-col">
							<div class="bar-track">
								<div
									class="bar-fill"
									style="height: {(day.cal / insightsData.maxCal) * 100}%; animation-delay: {i * 80}ms;"
								></div>
							</div>
							<span class="bar-label">{day.label}</span>
						</div>
					{/each}
				</div>
			</div>
		</section>

		<!-- Macro Balance Card -->
		<section class="insights-card macro-donut-card">
			<h3 class="insights-card-title">MACRO BALANCE</h3>
			<div class="donut-container">
				<svg class="donut-svg" viewBox="0 0 120 120">
					<circle class="donut-track" cx="60" cy="60" r="50"></circle>
					<!-- Protein arc -->
					<circle
						class="donut-segment protein-seg"
						cx="60" cy="60" r="50"
						stroke-dasharray="{(insightsData.proteinPct / 100) * 314.16} 314.16"
						stroke-dashoffset="0"
					></circle>
					<!-- Carbs arc -->
					<circle
						class="donut-segment carbs-seg"
						cx="60" cy="60" r="50"
						stroke-dasharray="{(insightsData.carbsPct / 100) * 314.16} 314.16"
						stroke-dashoffset="{-((insightsData.proteinPct / 100) * 314.16)}"
					></circle>
					<!-- Fat arc -->
					<circle
						class="donut-segment fat-seg"
						cx="60" cy="60" r="50"
						stroke-dasharray="{(insightsData.fatPct / 100) * 314.16} 314.16"
						stroke-dashoffset="{-(((insightsData.proteinPct + insightsData.carbsPct) / 100) * 314.16)}"
					></circle>
				</svg>
				<div class="donut-center">
					<span class="donut-center-label">Weekly kcal</span>
					<span class="donut-center-value">{(insightsData.avgCal * insightsData.totalDays).toLocaleString()}</span>
				</div>
			</div>
			<div class="donut-legend">
				<div class="donut-legend-item">
					<div class="donut-dot" style="background: var(--primary); box-shadow: 0 0 8px rgba(208, 188, 255, 0.6);"></div>
					<span class="donut-legend-pct">{insightsData.proteinPct}%</span>
					<span class="donut-legend-name">Protein</span>
				</div>
				<div class="donut-legend-item">
					<div class="donut-dot" style="background: var(--secondary); box-shadow: 0 0 8px rgba(78, 222, 163, 0.6);"></div>
					<span class="donut-legend-pct">{insightsData.carbsPct}%</span>
					<span class="donut-legend-name">Carbs</span>
				</div>
				<div class="donut-legend-item">
					<div class="donut-dot" style="background: var(--tertiary); box-shadow: 0 0 8px rgba(255, 185, 95, 0.6);"></div>
					<span class="donut-legend-pct">{insightsData.fatPct}%</span>
					<span class="donut-legend-name">Fat</span>
				</div>
			</div>
		</section>

		<!-- Stats Badges -->
		<section class="insights-badges">
			<div class="badge-card">
				<div class="badge-icon" style="background: color-mix(in srgb, var(--secondary) 20%, transparent); color: var(--secondary);">
					<span class="material-symbols-outlined">local_fire_department</span>
				</div>
				<p class="badge-value">{insightsData.streak}</p>
				<p class="badge-label">DAY STREAK</p>
			</div>
			<div class="badge-card">
				<div class="badge-icon" style="background: color-mix(in srgb, var(--primary) 20%, transparent); color: var(--primary);">
					<span class="material-symbols-outlined">task_alt</span>
				</div>
				<p class="badge-value">{insightsData.targetsHit}/{insightsData.totalDays}</p>
				<p class="badge-label">TARGETS HIT</p>
			</div>
			<div class="badge-card">
				<div class="badge-icon" style="background: color-mix(in srgb, var(--tertiary) 20%, transparent); color: var(--tertiary);">
					<span class="material-symbols-outlined">emoji_events</span>
				</div>
				<p class="badge-value">{insightsData.avgProtein}g</p>
				<p class="badge-label">AVG PROTEIN</p>
			</div>
			<div class="badge-card">
				<div class="badge-icon" style="background: color-mix(in srgb, var(--primary) 20%, transparent); color: var(--primary);">
					<span class="material-symbols-outlined">restaurant</span>
				</div>
				<p class="badge-value badge-value-sm">{insightsData.topFood}</p>
				<p class="badge-label">TOP FOOD</p>
			</div>
		</section>
	</main>
	{/if}

	<!-- PROFILE TAB -->
	{#if activeTab === 'profile'}
	<main class="main-content">
		<!-- Profile Card -->
		<section class="profile-card">
			<label class="profile-avatar" style="cursor: pointer; overflow: hidden; position: relative;">
				<input type="file" accept="image/*" style="display: none;" onchange={handleProfileUpload} />
				{#if profilePicture}
					<img src={profilePicture} alt="Profile" style="width: 100%; height: 100%; object-fit: cover;" />
				{:else}
					<span class="material-symbols-outlined" style="font-size: 48px; color: var(--primary);">person</span>
				{/if}
				<!-- Overlay edit icon -->
				<div style="position: absolute; bottom: 0; background: rgba(0,0,0,0.5); width: 100%; height: 24px; display: flex; justify-content: center; align-items: center;">
					<span class="material-symbols-outlined" style="font-size: 14px; color: white;">edit</span>
				</div>
			</label>
			<div class="profile-name-section">
				<input
					type="text"
					class="profile-name-input"
					bind:value={profileName}
					placeholder="Your name"
				/>
			</div>
		</section>

		<!-- Wizard Launcher Card -->
		<div class="profile-wizard-launcher" onclick={openCalibrationWizard} role="button" tabindex="0">
			<div class="profile-wizard-launcher-left">
				<span class="material-symbols-outlined profile-wizard-launcher-icon">tune</span>
				<div>
					<div class="profile-wizard-launcher-title">Recalculate Targets</div>
					<div class="profile-wizard-launcher-sub">Update your daily calories and macros</div>
				</div>
			</div>
			<span class="material-symbols-outlined" style="color: var(--outline); font-size: 20px;">chevron_right</span>
		</div>

		<!-- Body Metrics Grid -->
		<section class="profile-stats-grid">
			<div class="profile-stat-card">
				<span class="profile-stat-label">CURRENT WEIGHT</span>
				<div class="profile-stat-input-wrap">
					<input type="number" class="profile-stat-input" bind:value={profileWeight} min="20" max="300" />
					<span class="profile-stat-unit">kg</span>
				</div>
			</div>
			<div class="profile-stat-card">
				<span class="profile-stat-label">TARGET WEIGHT</span>
				<div class="profile-stat-input-wrap">
					<input type="number" class="profile-stat-input target" bind:value={profileTargetWeight} min="20" max="300" />
					<span class="profile-stat-unit">kg</span>
				</div>
			</div>
			<div class="profile-stat-card">
				<span class="profile-stat-label">HEIGHT</span>
				<div class="profile-stat-input-wrap">
					<input type="number" class="profile-stat-input" bind:value={profileHeight} min="80" max="250" />
					<span class="profile-stat-unit">cm ({cmToFtIn(profileHeight)})</span>
				</div>
			</div>
			<div class="profile-stat-card">
				<span class="profile-stat-label">AGE</span>
				<div class="profile-stat-input-wrap">
					<input type="number" class="profile-stat-input" bind:value={profileAge} min="12" max="100" />
					<span class="profile-stat-unit">years</span>
				</div>
			</div>
		</section>

		<!-- Daily Target & Macro Sliders -->
		<section class="profile-macro-card">
			<div class="profile-macro-header">
				<div>
					<h3 class="profile-section-title" style="margin-bottom: 4px;">DAILY TARGET</h3>
					<p class="profile-macro-sub">Set your daily calorie goal</p>
				</div>
				<div class="profile-cal-input-wrap">
					<input type="number" class="profile-cal-input" bind:value={goals.cal} min="800" max="8000" step="50" />
					<span class="profile-cal-unit">kcal</span>
				</div>
			</div>

			<div class="profile-macro-divider"></div>

			<div class="profile-macro-sliders">
				<div class="profile-macro-split-header">
					<span>MACRO SPLIT</span>
					<span>100%</span>
				</div>

				<!-- Protein Slider -->
				<div class="profile-slider-group">
					<div class="profile-slider-header">
						<div class="profile-slider-label">
							<div class="profile-dot" style="background: var(--secondary);"></div>
							<span>Protein</span>
						</div>
						<div class="profile-slider-value">
							<span class="profile-slider-grams">{proteinGrams}</span>
							<span class="profile-slider-pct">g ({proteinPct}%)</span>
						</div>
					</div>
					<input type="range" class="profile-range protein-range" min="10" max="60" bind:value={proteinPct} oninput={() => adjustSlider('protein')} />
				</div>

				<!-- Carbs Slider -->
				<div class="profile-slider-group">
					<div class="profile-slider-header">
						<div class="profile-slider-label">
							<div class="profile-dot" style="background: var(--tertiary);"></div>
							<span>Carbs</span>
						</div>
						<div class="profile-slider-value">
							<span class="profile-slider-grams">{carbsGrams}</span>
							<span class="profile-slider-pct">g ({carbsPct}%)</span>
						</div>
					</div>
					<input type="range" class="profile-range carbs-range" min="10" max="70" bind:value={carbsPct} oninput={() => adjustSlider('carbs')} />
				</div>

				<!-- Fat Slider -->
				<div class="profile-slider-group">
					<div class="profile-slider-header">
						<div class="profile-slider-label">
							<div class="profile-dot" style="background: var(--error);"></div>
							<span>Fat</span>
						</div>
						<div class="profile-slider-value">
							<span class="profile-slider-grams">{fatGrams}</span>
							<span class="profile-slider-pct">g ({fatPct}%)</span>
						</div>
					</div>
					<input type="range" class="profile-range fat-range" min="10" max="60" bind:value={fatPct} oninput={() => adjustSlider('fat')} />
				</div>
			</div>

			<!-- Visual Split Bar -->
			<div class="profile-split-bar">
				<div style="width: {proteinPct}%; background: var(--secondary);"></div>
				<div style="width: {carbsPct}%; background: var(--tertiary);"></div>
				<div style="width: {fatPct}%; background: var(--error);"></div>
			</div>
		</section>

		<!-- Fiber Goal -->
		<section class="profile-fiber-card">
			<div class="profile-fiber-left">
				<span class="material-symbols-outlined" style="color: var(--primary); font-size: 22px;">grass</span>
				<span class="profile-fiber-label">Fiber Goal</span>
			</div>
			<div class="profile-fiber-right">
				<input type="number" class="profile-fiber-input" bind:value={goals.fiber} min="0" max="100" />
				<span class="profile-fiber-unit">g/day</span>
			</div>
		</section>

		<!-- Google Health / Fitbit Air Sync -->
		<section class="profile-health-card">
			<div class="profile-health-top">
				<div class="profile-health-left">
					<div class="profile-health-icon">
						<span class="material-symbols-outlined">watch</span>
					</div>
					<div>
						<div class="profile-health-title-row">
							<span class="profile-health-title">Google Health Sync</span>
							{#if healthConnected}
								<span class="profile-health-badge connected">Connected</span>
							{/if}
						</div>
						<p class="profile-health-sub">
							{#if healthConnected}
								{#if healthSyncing}
									Syncing meals to Fitbit Air / Google Health...
								{:else if healthPendingCount > 0}
									{healthPendingCount} unsynced meal{healthPendingCount === 1 ? '' : 's'} from the last 7 days
								{:else}
									Meals auto-sync with your Fitbit Air
								{/if}
							{:else if healthConfigured}
								Auto-sync logged meals to your Fitbit Air / Google Health app
							{:else}
								Set GOOGLE_CLIENT_ID &amp; GOOGLE_CLIENT_SECRET in .env to connect
							{/if}
						</p>
					</div>
				</div>
			</div>

			{#if healthMessage}
				<p class="profile-health-msg ok">{healthMessage}</p>
			{/if}
			{#if healthError}
				<p class="profile-health-msg err">{healthError}</p>
			{/if}

			<div class="profile-health-actions">
				{#if healthConnected}
					<button
						type="button"
						class="profile-health-btn primary"
						onclick={() => syncMealsToHealth()}
						disabled={healthSyncing || healthPendingCount === 0}
					>
						{healthSyncing ? 'Syncing...' : healthPendingCount > 0 ? `Sync ${healthPendingCount} pending` : 'All synced'}
					</button>
					<button
						type="button"
						class="profile-health-btn ghost"
						onclick={disconnectGoogleHealth}
						disabled={healthSyncing}
					>
						Disconnect
					</button>
				{:else if healthConfigured}
					<a href="/api/health/connect" class="profile-health-btn primary">
						Connect Google Health
					</a>
				{:else}
					<button type="button" class="profile-health-btn ghost" disabled>
						OAuth Setup Required
					</button>
				{/if}
			</div>
		</section>

		<!-- Save Button -->
		<button class="profile-save-btn" onclick={saveProfile}>
			{profileSaved ? '✓  Saved!' : 'Save Goals'}
		</button>

		<!-- Foods in database count -->
		<div class="profile-db-count">
			<span class="material-symbols-outlined" style="font-size: 16px; color: var(--outline);">database</span>
			<span>{dbCount} foods learned</span>
		</div>
	</main>
	{/if}

	<!-- PWA Install Banner -->
	{#if showInstallBanner}
		<div class="install-banner">
			<div class="install-banner-content">
				<div class="install-banner-icon">
					<img src="/favicon.png" alt="App Icon" style="width: 100%; height: 100%; border-radius: 8px;" onerror={(e) => e.target.style.display = 'none'} />
					<span class="material-symbols-outlined fallback-icon">restaurant</span>
				</div>
				<div class="install-banner-text">
					<p class="install-banner-title">Add iatethis to Home Screen</p>
					<p class="install-banner-sub">Log your meals faster and completely offline.</p>
				</div>
			</div>
			<div class="install-banner-actions">
				<button class="install-btn-secondary" onclick={dismissInstall}>Not now</button>
				<button class="install-btn-primary" onclick={triggerInstall}>Install</button>
			</div>
		</div>
	{/if}

	<!-- Bottom Navigation Bar -->
	<nav
		class="bottom-nav"
		class:is-pressed={isNavPressed}
		aria-label="Primary navigation"
		onpointermove={handleNavGlintMove}
		onpointerleave={() => { navGlint = { ...navGlint, visible: false }; }}
	>
		<div
			class="bottom-nav-glint"
			style:opacity={navGlint.visible ? 1 : 0}
			style:transform="translate3d({navGlint.x}px, 0, 0)"
			aria-hidden="true"
		></div>

		<div
			class="bottom-nav-track"
			role="group"
			aria-label="Navigation tabs"
			bind:this={navTrackEl}
			onpointerdown={handleNavPointerDown}
			onpointermove={handleNavTrackMove}
			onpointerup={(e) => finishNavPointer(e, true)}
			onpointercancel={(e) => finishNavPointer(e, false)}
		>
			<div
				class="nav-glass-lens"
				style:transform="translate3d({navLens.current * 100}%, 0, 0) scale({navLensScaleX}, {navLensScaleY})"
				aria-hidden="true"
			></div>

			{#each NAV_TABS as tab}
				<button
					type="button"
					class="nav-btn nav-btn-hit {activeTab === tab.id ? 'active' : ''}"
					aria-label={tab.label}
					aria-current={activeTab === tab.id ? 'page' : undefined}
					onclick={() => handleNavClick(tab.id)}
				></button>
			{/each}

			<div
				class="nav-btn-base"
				style:clip-path={navBaseClipPath}
				aria-hidden="true"
			>
				{#each NAV_TABS as tab}
					<div class="nav-btn">
						<span class="material-symbols-outlined">{tab.icon}</span>
						<span class="nav-btn-label">{tab.label}</span>
					</div>
				{/each}
			</div>

			<div
				class="nav-btn-overlay"
				style:clip-path="inset(0 {navClipRight}% 0 {navClipLeft}% round 9999px)"
				aria-hidden="true"
			>
				{#each NAV_TABS as tab}
					<div class="nav-btn nav-btn-lit">
						<span class="material-symbols-outlined">{tab.icon}</span>
						<span class="nav-btn-label">{tab.label}</span>
					</div>
				{/each}
			</div>
		</div>
	</nav>

	<!-- Onboarding & Calibration Modal -->
	{#if showOnboarding}
		<div class="onboarding-overlay" transition:fade={{ duration: 250 }}>
			<div class="onboarding-modal" transition:fly={{ y: 24, duration: 300, easing: cubicOut }}>
				<!-- Stepper -->
				<div class="onboarding-stepper">
					<div class="onboarding-step-dots">
						<div class="onboarding-dot {onboardingStep === 1 ? 'active' : onboardingStep > 1 ? 'done' : ''}"></div>
						<div class="onboarding-dot {onboardingStep === 2 ? 'active' : onboardingStep > 2 ? 'done' : ''}"></div>
						<div class="onboarding-dot {onboardingStep === 3 ? 'active' : ''}"></div>
					</div>
					<span class="onboarding-step-label">Step {onboardingStep} of 3</span>
				</div>

				{#if onboardingStep === 1}
					<!-- STEP 1: Body Metrics & Basics -->
					<div class="onboarding-step-body" in:fly={{ x: stepDirection * 35, duration: 240, easing: cubicOut }}>
						<div class="onboarding-header">
							<h2 class="onboarding-title">Welcome to iatethis</h2>
							<p class="onboarding-subtitle">Set up your profile to calculate your daily burn.</p>
						</div>

						<div class="onboarding-field">
							<label class="onboarding-label" for="onboarding-name">Name</label>
							<input
								id="onboarding-name"
								type="text"
								class="onboarding-text-input"
								bind:value={profileName}
								placeholder="Your name"
							/>
						</div>

						<div class="onboarding-field">
							<span class="onboarding-label">Gender</span>
							<div class="onboarding-sex-grid">
								<button
									type="button"
									class="onboarding-pill-btn {profileSex === 'male' ? 'active' : ''}"
									onclick={() => profileSex = 'male'}
								>Male</button>
								<button
									type="button"
									class="onboarding-pill-btn {profileSex === 'female' ? 'active' : ''}"
									onclick={() => profileSex = 'female'}
								>Female</button>
								<button
									type="button"
									class="onboarding-pill-btn {profileSex === 'other' ? 'active' : ''}"
									onclick={() => profileSex = 'other'}
								>Other</button>
							</div>
						</div>

						<div class="onboarding-metric-row">
							<div class="onboarding-metric-card">
								<span class="onboarding-label">Height</span>
								<div class="onboarding-metric-input-wrap">
									<input type="number" class="onboarding-metric-input" bind:value={profileHeight} min="80" max="250" />
									<span class="onboarding-metric-unit">cm</span>
								</div>
								<span class="onboarding-metric-helper">{cmToFtIn(profileHeight)}</span>
							</div>

							<div class="onboarding-metric-card">
								<span class="onboarding-label">Weight</span>
								<div class="onboarding-metric-input-wrap">
									<input type="number" class="onboarding-metric-input" bind:value={profileWeight} min="20" max="300" />
									<span class="onboarding-metric-unit">kg</span>
								</div>
								<span class="onboarding-metric-helper">Target: {profileTargetWeight || profileWeight}kg</span>
							</div>
						</div>

						<div class="onboarding-metric-row">
							<div class="onboarding-metric-card">
								<span class="onboarding-label">Age</span>
								<div class="onboarding-metric-input-wrap">
									<input type="number" class="onboarding-metric-input" bind:value={profileAge} min="12" max="100" />
									<span class="onboarding-metric-unit">years</span>
								</div>
							</div>

							<div class="onboarding-metric-card">
								<span class="onboarding-label">Target Weight</span>
								<div class="onboarding-metric-input-wrap">
									<input type="number" class="onboarding-metric-input" bind:value={profileTargetWeight} min="20" max="300" />
									<span class="onboarding-metric-unit">kg</span>
								</div>
							</div>
						</div>

						<div class="onboarding-actions">
							<button type="button" class="onboarding-skip-btn" onclick={skipOnboarding}>Skip</button>
							<button type="button" class="onboarding-next-btn" onclick={() => goToStep(2)}>
								<span>Next: Goals</span>
								<span class="material-symbols-outlined" style="font-size: 18px;">arrow_forward</span>
							</button>
						</div>
					</div>

				{:else if onboardingStep === 2}
					<!-- STEP 2: Goal & Activity Level -->
					<div class="onboarding-step-body" in:fly={{ x: stepDirection * 35, duration: 240, easing: cubicOut }}>
						<div class="onboarding-header">
							<h2 class="onboarding-title">Your Goal & Activity</h2>
							<p class="onboarding-subtitle">Pick your goal and how often you work out.</p>
						</div>

						<div class="onboarding-field">
							<span class="onboarding-label">Primary Goal</span>
							<div class="onboarding-goals-list">
								<button
									type="button"
									class="onboarding-goal-card {profileObjective === 'fat_loss' ? 'active' : ''}"
									onclick={() => profileObjective = 'fat_loss'}
								>
									<div class="onboarding-badge">-20%</div>
									<div class="onboarding-goal-text">
										<span class="onboarding-goal-title">Fat Loss</span>
										<span class="onboarding-goal-desc">Cut calories, keep protein high so you hold onto muscle.</span>
									</div>
								</button>

								<button
									type="button"
									class="onboarding-goal-card {profileObjective === 'maintenance' ? 'active' : ''}"
									onclick={() => profileObjective = 'maintenance'}
								>
									<div class="onboarding-badge">1.0×</div>
									<div class="onboarding-goal-text">
										<span class="onboarding-goal-title">Maintenance</span>
										<span class="onboarding-goal-desc">Eat what you burn. Keep your current weight.</span>
									</div>
								</button>

								<button
									type="button"
									class="onboarding-goal-card {profileObjective === 'muscle_gain' ? 'active' : ''}"
									onclick={() => profileObjective = 'muscle_gain'}
								>
									<div class="onboarding-badge">+15%</div>
									<div class="onboarding-goal-text">
										<span class="onboarding-goal-title">Muscle Gain</span>
										<span class="onboarding-goal-desc">Small surplus to build muscle without gaining fat.</span>
									</div>
								</button>
							</div>
						</div>

						<div class="onboarding-field">
							<span class="onboarding-label">Daily Activity Level</span>
							<div class="onboarding-activity-grid">
								{#each Object.values(ACTIVITY_LEVELS) as act}
									<button
										type="button"
										class="onboarding-activity-card {profileActivity === act.id ? 'active' : ''}"
										onclick={() => profileActivity = act.id}
									>
										<div class="onboarding-chip-top">
											<span class="onboarding-chip-name">{act.label}</span>
											<span class="onboarding-chip-tag">{act.tag}</span>
										</div>
										<span class="onboarding-chip-desc">{act.desc}</span>
									</button>
								{/each}
							</div>
						</div>

						<div class="onboarding-actions">
							<button type="button" class="onboarding-back-btn" onclick={() => goToStep(1)}>
								<span>Back</span>
							</button>
							<button type="button" class="onboarding-next-btn" onclick={() => goToStep(3)}>
								<span>See Targets</span>
								<span class="material-symbols-outlined" style="font-size: 18px;">arrow_forward</span>
							</button>
						</div>
					</div>

				{:else if onboardingStep === 3}
					<!-- STEP 3: Plan Preview & Confirmation -->
					<div class="onboarding-step-body" in:fly={{ x: stepDirection * 35, duration: 240, easing: cubicOut }}>
						<div class="onboarding-header">
							<h2 class="onboarding-title">Your Daily Target</h2>
							<p class="onboarding-subtitle">Calculated from your body stats.</p>
						</div>

						<div class="onboarding-plan-hero">
							<span class="onboarding-plan-tag">
								{wizardPlan.objectiveLabel} • {wizardPlan.diffFromMaintenance > 0 ? `+${wizardPlan.diffFromMaintenance}` : wizardPlan.diffFromMaintenance} kcal
							</span>
							<div class="onboarding-plan-cal">
								{(animatedCal || wizardPlan.targetCal).toLocaleString()}
								<span class="onboarding-plan-unit">kcal / day</span>
							</div>
							<div class="onboarding-plan-stats-row">
								<span>Base burn: {wizardPlan.bmr} kcal</span>
								<span>•</span>
								<span>Maintenance: {wizardPlan.tdee} kcal</span>
							</div>
						</div>

						<div class="onboarding-macros-card">
							<span class="onboarding-label">Daily Macros</span>
							<div class="profile-split-bar onboarding-split-bar" style="margin: 4px 0 8px;">
								<div style="width: {wizardPlan.proteinPct}%; background: var(--secondary);"></div>
								<div style="width: {wizardPlan.carbsPct}%; background: var(--tertiary);"></div>
								<div style="width: {wizardPlan.fatPct}%; background: var(--error);"></div>
							</div>
							<div class="onboarding-macro-row">
								<div class="onboarding-macro-col">
									<span class="onboarding-macro-name">
										<span class="profile-dot" style="background: var(--secondary); width: 6px; height: 6px;"></span>
										Protein
									</span>
									<span class="onboarding-macro-grams">{wizardPlan.proteinGrams}g</span>
									<span class="onboarding-macro-pct">{wizardPlan.proteinPct}%</span>
								</div>
								<div class="onboarding-macro-col">
									<span class="onboarding-macro-name">
										<span class="profile-dot" style="background: var(--tertiary); width: 6px; height: 6px;"></span>
										Carbs
									</span>
									<span class="onboarding-macro-grams">{wizardPlan.carbsGrams}g</span>
									<span class="onboarding-macro-pct">{wizardPlan.carbsPct}%</span>
								</div>
								<div class="onboarding-macro-col">
									<span class="onboarding-macro-name">
										<span class="profile-dot" style="background: var(--error); width: 6px; height: 6px;"></span>
										Fat
									</span>
									<span class="onboarding-macro-grams">{wizardPlan.fatGrams}g</span>
									<span class="onboarding-macro-pct">{wizardPlan.fatPct}%</span>
								</div>
							</div>
						</div>

						<div class="onboarding-actions">
							<button type="button" class="onboarding-back-btn" onclick={() => goToStep(2)}>
								<span>Adjust</span>
							</button>
							<button type="button" class="onboarding-next-btn" onclick={() => applyCalibratedPlan(wizardPlan)}>
								<span>Start Tracking</span>
								<span class="material-symbols-outlined" style="font-size: 18px;">check</span>
							</button>
						</div>
					</div>
				{/if}
			</div>
		</div>
	{/if}
</div>
