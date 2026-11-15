import test from 'node:test';
import assert from 'node:assert/strict';
import {
	calculateBMR,
	calculateTDEE,
	calculateNutritionPlan,
	cmToFtIn,
	OBJECTIVES,
	ACTIVITY_LEVELS
} from './calculator.js';

test('BMR calculation follows Mifflin-St Jeor formula accurately', () => {
	// 70kg, 175cm, 25yo male: 10(70) + 6.25(175) - 5(25) + 5 = 700 + 1093.75 - 125 + 5 = 1673.75 -> 1674
	const maleBmr = calculateBMR({ weightKg: 70, heightCm: 175, age: 25, sex: 'male' });
	assert.equal(maleBmr, 1674);

	// 60kg, 165cm, 30yo female: 10(60) + 6.25(165) - 5(30) - 161 = 600 + 1031.25 - 150 - 161 = 1320.25 -> 1320
	const femaleBmr = calculateBMR({ weightKg: 60, heightCm: 165, age: 30, sex: 'female' });
	assert.equal(femaleBmr, 1320);

	// Other/unspecified sex uses midpoint offset (-78)
	const otherBmr = calculateBMR({ weightKg: 70, heightCm: 175, age: 25, sex: 'other' });
	assert.equal(otherBmr, 1591);
});

test('TDEE properly scales with activity level multiplier', () => {
	const bmr = 1600;
	assert.equal(calculateTDEE(bmr, 'sedentary'), Math.round(1600 * 1.2));
	assert.equal(calculateTDEE(bmr, 'light'), Math.round(1600 * 1.375));
	assert.equal(calculateTDEE(bmr, 'moderate'), Math.round(1600 * 1.55));
	assert.equal(calculateTDEE(bmr, 'active'), Math.round(1600 * 1.725));
});

test('calculateNutritionPlan produces valid goals and macros for all objectives', () => {
	for (const objective of ['fat_loss', 'maintenance', 'muscle_gain']) {
		const plan = calculateNutritionPlan({
			weightKg: 75,
			heightCm: 180,
			age: 26,
			sex: 'male',
			activityLevel: 'moderate',
			objective
		});

		assert.ok(plan.targetCal >= 1400, 'Target calories should respect safety floor');
		assert.equal(plan.proteinPct + plan.carbsPct + plan.fatPct, 100, 'Percentages sum to 100%');
		assert.ok(plan.proteinGrams > 0, 'Protein grams must be positive');
		assert.ok(plan.carbsGrams > 0, 'Carbs grams must be positive');
		assert.ok(plan.fatGrams > 0, 'Fat grams must be positive');
		assert.ok(plan.fiberGrams >= 25, 'Fiber meets baseline RDA');

		if (objective === 'fat_loss') {
			assert.ok(plan.targetCal < plan.tdee, 'Fat loss should be in deficit');
		} else if (objective === 'muscle_gain') {
			assert.ok(plan.targetCal > plan.tdee, 'Muscle gain should be in surplus');
		} else {
			assert.ok(Math.abs(plan.targetCal - plan.tdee) <= 25, 'Maintenance should closely match TDEE');
		}
	}
});

test('cmToFtIn converts metric height to imperial display text', () => {
	assert.equal(cmToFtIn(175), `5'9"`);
	assert.equal(cmToFtIn(183), `6'0"`);
	assert.equal(cmToFtIn(152), `5'0"`);
	assert.equal(cmToFtIn(0), '');
});
