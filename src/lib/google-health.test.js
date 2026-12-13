import test from 'node:test';
import assert from 'node:assert/strict';
import {
	inferMealType,
	formatFoodDisplayName,
	buildNutritionLogPayload,
	extractCreatedDataPointName,
	sanitizeResourceNames
} from './google-health.js';

test('inferMealType classifies local hours across timezones accurately', () => {
	/* 08:30 IST (+05:30 = 19800s) is 03:00 UTC -> BREAKFAST */
	assert.equal(inferMealType('2026-12-12T03:00:00Z', 19800), 'BREAKFAST');
	/* 13:00 IST is 07:30 UTC -> LUNCH */
	assert.equal(inferMealType('2026-12-12T07:30:00Z', 19800), 'LUNCH');
	/* 16:30 IST is 11:00 UTC -> SNACK */
	assert.equal(inferMealType('2026-12-12T11:00:00Z', 19800), 'SNACK');
	/* 20:00 IST is 14:30 UTC -> DINNER */
	assert.equal(inferMealType('2026-12-12T14:30:00Z', 19800), 'DINNER');
});

test('formatFoodDisplayName includes clean quantity and truncates long strings', () => {
	assert.equal(formatFoodDisplayName({ name: 'dal tadka', qty: 1, unit: 'bowl' }), 'dal tadka (1 bowl)');
	assert.equal(formatFoodDisplayName({ name: 'boiled egg', qty: 3, unit: 'piece' }), 'boiled egg (3)');
	assert.equal(formatFoodDisplayName({ name: 'whey', qty: 1, unit: 'serving' }), 'whey (1 serving)');

	const longName = 'x'.repeat(120);
	const formatted = formatFoodDisplayName({ name: longName });
	assert.equal(formatted.length, 100);
	assert.ok(formatted.endsWith('...'));
});

test('buildNutritionLogPayload produces valid Google Health v4 nutritionLog shape', () => {
	const payload = buildNutritionLogPayload(
		{
			name: 'paneer bhurji',
			qty: 1,
			unit: 'cup',
			cal: 320.46,
			carbs: 8.21,
			fat: 22.84,
			protein: 19.55,
			fiber: 1.72
		},
		'2026-12-12T08:00:00.000Z',
		19800
	);

	assert.equal(payload.nutritionLog.foodDisplayName, 'paneer bhurji (1 cup)');
	assert.equal(payload.nutritionLog.mealType, 'LUNCH');
	assert.equal(payload.nutritionLog.interval.startTime, '2026-12-12T08:00:00.000Z');
	assert.equal(payload.nutritionLog.interval.endTime, '2026-12-12T08:05:00.000Z');
	assert.equal(payload.nutritionLog.interval.startUtcOffset, '19800s');
	assert.equal(payload.nutritionLog.energy.kcal, 320.5);
	assert.equal(payload.nutritionLog.totalCarbohydrate.grams, 8.2);
	assert.equal(payload.nutritionLog.totalFat.grams, 22.8);
	assert.deepEqual(payload.nutritionLog.nutrients, [
		{ nutrient: 'PROTEIN', quantity: { grams: 19.6 } },
		{ nutrient: 'DIETARY_FIBER', quantity: { grams: 1.7 } }
	]);
});

test('extractCreatedDataPointName handles Operation wrapper and normalizes user id', () => {
	assert.equal(
		extractCreatedDataPointName({
			done: true,
			response: {
				name: 'users/11223344/dataTypes/nutrition-log/dataPoints/dp_999'
			}
		}),
		'users/me/dataTypes/nutrition-log/dataPoints/dp_999'
	);
	assert.equal(
		extractCreatedDataPointName({
			name: 'users/me/dataTypes/nutrition-log/dataPoints/dp_123'
		}),
		'users/me/dataTypes/nutrition-log/dataPoints/dp_123'
	);
	assert.equal(extractCreatedDataPointName({}), null);
});

test('sanitizeResourceNames keeps valid unique nutrition-log resource names only', () => {
	const result = sanitizeResourceNames([
		'users/me/dataTypes/nutrition-log/dataPoints/abc123',
		'users/987654/dataTypes/nutrition-log/dataPoints/abc123',
		'users/me/dataTypes/steps/dataPoints/bad',
		'',
		null,
		'users/987654/dataTypes/nutrition-log/dataPoints/def456'
	]);

	assert.deepEqual(result, [
		'users/me/dataTypes/nutrition-log/dataPoints/abc123',
		'users/me/dataTypes/nutrition-log/dataPoints/def456'
	]);
});
