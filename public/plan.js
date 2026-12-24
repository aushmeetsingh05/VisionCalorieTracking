// Works out a daily calorie and macro target.
// Resting burn: Mifflin-St Jeor equation. Weight change: about 7,700 kcal per kg.

const KCAL_PER_KG = 7700;
const ACTIVITY = { sitting: 1.2, feet: 1.35, physical: 1.5 };
const PER_WORKOUT = 0.06; // so sitting + 5 workouts a week is 1.5
const RATES = {
  lose: { slow: 0.25, steady: 0.5, fast: 0.75 },
  gain: { slow: 0.125, steady: 0.25, fast: 0.35 },
};
const MIN_KCAL = { male: 1500, female: 1200 };

export const directionOf = (kg, goalKg) => (Math.abs(kg - goalKg) < 0.5 ? "maintain" : goalKg < kg ? "lose" : "gain");
export const rateFor = (direction, pace) => RATES[direction]?.[pace] ?? 0;

export function makePlan(profile, kg, year = new Date().getFullYear()) {
  const { sex, birthYear, heightCm, goalKg, activity, workouts, pace } = profile;
  const age = year - birthYear;
  const resting = 10 * kg + 6.25 * heightCm - 5 * age + (sex === "male" ? 5 : -161);
  const maintenance = resting * Math.min(ACTIVITY[activity] + workouts * PER_WORKOUT, 1.9);

  let direction = directionOf(kg, goalKg);
  let note = "";
  if (direction !== "maintain" && age < 18) {
    direction = "maintain";
    note = "This shows what it takes to stay at your current weight. Under 18, check with a doctor before cutting or adding calories.";
  } else if (direction === "lose" && goalKg / (heightCm / 100) ** 2 < 18.5) {
    direction = "maintain";
    note = "Your goal weight is below the healthy range for your height, so this shows what it takes to stay at your current weight.";
  }

  let target = maintenance;
  if (direction === "gain") target += (rateFor("gain", pace) * KCAL_PER_KG) / 7;
  if (direction === "lose") {
    const wanted = maintenance - (rateFor("lose", pace) * KCAL_PER_KG) / 7;
    const floor = Math.min(MIN_KCAL[sex], maintenance);
    target = Math.max(wanted, floor);
    if (target > wanted) note = `Raised to ${Math.round(floor).toLocaleString("en-US")} calories, because eating less than that isn't recommended without a doctor. You'll lose weight more slowly than the pace you picked.`;
  }

  target = Math.round(target / 10) * 10;
  const weeklyKg = direction === "maintain" ? 0 : (Math.abs(target - maintenance) * 7) / KCAL_PER_KG;
  const protein = Math.round(1.8 * (direction === "lose" ? goalKg : kg));
  const fat = Math.round((target * 0.27) / 9);
  const carbs = Math.max(0, Math.round((target - protein * 4 - fat * 9) / 4));
  return {
    direction,
    maintenance: Math.round(maintenance / 10) * 10,
    calories: target,
    protein,
    carbs,
    fat,
    weeklyKg,
    weeks: weeklyKg > 0.02 ? Math.ceil(Math.abs(kg - goalKg) / weeklyKg) : null,
    note,
  };
}
