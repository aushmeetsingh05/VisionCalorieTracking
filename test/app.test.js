import assert from "node:assert/strict";
import { test } from "node:test";
import { makePlan } from "../public/plan.js";
import { buildBody, parseEstimate } from "../src/estimate.js";

const base = { sex: "male", birthYear: 1996, heightCm: 180, goalKg: 75, activity: "sitting", workouts: 5, pace: "steady" };

test("losing weight: Mifflin-St Jeor x activity, minus the deficit", () => {
  // resting = 850 + 1125 - 150 + 5 = 1830; x1.5 = 2745; -550 = 2195
  const p = makePlan(base, 85, 2026);
  assert.equal(p.maintenance, 2750);
  assert.equal(p.calories, 2200);
  assert.equal(p.protein, 135);
  assert.ok(Math.abs(p.protein * 4 + p.carbs * 4 + p.fat * 9 - p.calories) < 10);
  assert.equal(p.weeks, 21);
});

test("gaining and maintaining", () => {
  assert.ok(makePlan({ ...base, goalKg: 90 }, 85, 2026).calories > 2745);
  assert.equal(makePlan({ ...base, goalKg: 85 }, 85, 2026).direction, "maintain");
});

test("never goes below the minimum", () => {
  const p = makePlan({ sex: "female", birthYear: 1966, heightCm: 155, goalKg: 50, activity: "sitting", workouts: 0, pace: "fast" }, 58, 2026);
  assert.equal(p.calories, 1200);
  assert.match(p.note, /1,200/);
});

test("no deficit for underweight goals or under 18", () => {
  assert.equal(makePlan({ ...base, goalKg: 55 }, 85, 2026).direction, "maintain");
  assert.equal(makePlan({ ...base, birthYear: 2010 }, 85, 2026).direction, "maintain");
});

test("reads a Gemini reply, skipping thoughts and totalling items", () => {
  const item = { name: "Rice", portion: "1 cup", calories: 205.4, protein: 4.3, carbs: 45, fat: -1 };
  const body = JSON.stringify({ is_food: true, transcript: "", name: "Rice", items: [item, item], tip: "" });
  const r = parseEstimate({ steps: [{ type: "thought" }, { type: "model_output", content: [{ type: "text", text: body }] }] });
  assert.deepEqual([r.isFood, r.calories, r.protein, r.fat], [true, 410, 8, 0]);
  assert.throws(() => parseEstimate({ steps: [] }), /incomplete/);
});

test("request body matches plain JSON, including non-English text", () => {
  const [a, b] = [Uint8Array.from([255, 216, 1, 2]).buffer, Uint8Array.from([9, 8, 7]).buffer];
  const make = (x, y) => ({ input: [{ data: x }, { data: y }, { text: 'crème "brûlée" 🍮 AAA' }] });
  const built = buildBody(make("AAA", "BBB"), [["AAA", a], ["BBB", b]]);
  assert.deepEqual(JSON.parse(built.toString("utf8")), make("/9gBAg==", "CQgH"));
});
