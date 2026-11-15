/**
 * Nutrition & TDEE Calculator Engine
 * Uses the Mifflin-St Jeor Equation (clinical gold standard).
 */

export const ACTIVITY_LEVELS = {
	sedentary: {
		id: 'sedentary',
		label: 'Sedentary',
		desc: 'Desk job, little or no exercise',
		multiplier: 1.2,
		icon: 'chair'
	},
	light: {
		id: 'light',
		label: 'Lightly Active',
		desc: 'Exercise or walking 1–3 days/wk',
		multiplier: 1.375,
		icon: 'directions_walk'
	},
	moderate: {
		id: 'moderate',
		label: 'Moderately Active',
		desc: 'Active sports or gym 3–5 days/wk',
		multiplier: 1.55,
		icon: 'fitness_center'
	},
	active: {
		id: 'active',
		label: 'Very Active',
		desc: 'Hard training or physical job 6–7 days/wk',
		multiplier: 1.725,
		icon: 'bolt'
	}
};

export const OBJECTIVES = {
	fat_loss: {
		id: 'fat_loss',
		label: 'Lose Fat',
		desc: 'Healthy calorie deficit with high protein retention',
		icon: 'trending_down',
		multiplier: 0.80, // 20% deficit
		proteinPct: 35,
		carbsPct: 35,
		fatPct: 30
	},
	maintenance: {
		id: 'maintenance',
		label: 'Maintain',
		desc: 'Steady energy, weight stability & peak health',
		icon: 'balance',
		multiplier: 1.0, // 100% TDEE
		proteinPct: 30,
		carbsPct: 45,
		fatPct: 25
	},
	muscle_gain: {
		id: 'muscle_gain',
		label: 'Build Muscle',
		desc: 'Lean caloric surplus to power hypertrophy',
		icon: 'trending_up',
		multiplier: 1.15, // 15% surplus
		proteinPct: 30,
		carbsPct: 50,
		fatPct: 20
	}
};

/**
 * Calculate Basal Metabolic Rate (BMR) via Mifflin-St Jeor formula
 * @param {{ weightKg: number, heightCm: number, age: number, sex?: 'male'|'female'|'other' }} params
 * @returns {number}
 */
export function calculateBMR({ weightKg = 70, heightCm = 175, age = 25, sex = 'male' }) {
	const w = Math.max(20, Math.min(300, Number(weightKg) || 70));
	const h = Math.max(80, Math.min(250, Number(heightCm) || 175));
	const a = Math.max(12, Math.min(100, Number(age) || 25));

	let base = (10 * w) + (6.25 * h) - (5 * a);

	if (sex === 'male') {
		base += 5;
	} else if (sex === 'female') {
		base -= 161;
	} else {
		// Midpoint for unspecified or non-binary
		base -= 78;
	}

	return Math.round(base);
}

/**
 * Calculate Total Daily Energy Expenditure (TDEE)
 * @param {number} bmr
 * @param {string} activityKey
 * @returns {number}
 */
export function calculateTDEE(bmr, activityKey = 'moderate') {
	const activity = ACTIVITY_LEVELS[activityKey] || ACTIVITY_LEVELS.moderate;
	return Math.round(bmr * activity.multiplier);
}

/**
 * Calculate complete personalized nutrition plan
 * @param {{
 *   weightKg?: number,
 *   heightCm?: number,
 *   age?: number,
 *   sex?: 'male'|'female'|'other',
 *   activityLevel?: string,
 *   objective?: 'fat_loss'|'maintenance'|'muscle_gain'
 * }} params
 */
export function calculateNutritionPlan({
	weightKg = 70,
	heightCm = 175,
	age = 25,
	sex = 'male',
	activityLevel = 'moderate',
	objective = 'maintenance'
} = {}) {
	const bmr = calculateBMR({ weightKg, heightCm, age, sex });
	const tdee = calculateTDEE(bmr, activityLevel);
	const obj = OBJECTIVES[objective] || OBJECTIVES.maintenance;

	// Calculate target calories with goal multiplier
	let targetCal = Math.round(tdee * obj.multiplier);

	// Safe physiological calorie floor
	const minFloor = sex === 'male' ? 1400 : 1200;
	if (targetCal < minFloor) {
		targetCal = minFloor;
	}

	// Round to nearest 25 kcal for neat UX
	targetCal = Math.round(targetCal / 25) * 25;

	const proteinPct = obj.proteinPct;
	const carbsPct = obj.carbsPct;
	const fatPct = obj.fatPct;

	// Gram conversions: 4 kcal/g for Protein & Carbs, 9 kcal/g for Fat
	const proteinGrams = Math.round((targetCal * (proteinPct / 100)) / 4);
	const carbsGrams = Math.round((targetCal * (carbsPct / 100)) / 4);
	const fatGrams = Math.round((targetCal * (fatPct / 100)) / 9);

	// Recommended fiber: ~14g per 1000 kcal, bounded between 25g and 45g
	const fiberGrams = Math.max(25, Math.min(45, Math.round((targetCal / 1000) * 14)));

	return {
		bmr,
		tdee,
		targetCal,
		diffFromMaintenance: targetCal - tdee,
		proteinGrams,
		carbsGrams,
		fatGrams,
		fiberGrams,
		proteinPct,
		carbsPct,
		fatPct,
		objective: obj.id,
		objectiveLabel: obj.label,
		activityLevel
	};
}

/**
 * Format centimeters to feet and inches for display helper
 * @param {number} cm
 * @returns {string} e.g. "5'9\""
 */
export function cmToFtIn(cm) {
	if (!cm || cm <= 0) return '';
	const totalInches = cm / 2.54;
	const feet = Math.floor(totalInches / 12);
	const inches = Math.round(totalInches % 12);
	if (inches === 12) {
		return `${feet + 1}'0"`;
	}
	return `${feet}'${inches}"`;
}
