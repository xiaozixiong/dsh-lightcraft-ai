import { GradeError } from './errors.js';
import { canonicalize } from './canonical.js';

export const RECIPE_SCHEMA = 'dsh-color.recipe/v1';

export function diffControls(beforeControls, afterControls) {
  const before = new Map(beforeControls.map((c) => [c.id, c]));
  const diff = [];
  for (const c of afterControls) {
    const b = before.get(c.id);
    if (!b) continue;
    if (b.value !== c.value) {
      const item = { control: c.id, before: b.value, after: c.value };
      if (c.label) item.label = c.label;
      diff.push(item);
    }
  }
  return diff;
}

export function validateRecipe(recipe) {
  if (!recipe || typeof recipe !== 'object' || Array.isArray(recipe)) throw new GradeError('RECIPE_INVALID', 'recipe must be an object');
  if (recipe.schema !== RECIPE_SCHEMA) throw new GradeError('RECIPE_INVALID', `recipe.schema must be "${RECIPE_SCHEMA}"`);
  if (typeof recipe.name !== 'string' || !recipe.name.trim()) throw new GradeError('RECIPE_INVALID', 'recipe.name must be a non-empty string');
  if (!recipe.final || typeof recipe.final !== 'object' || !recipe.final.develop || typeof recipe.final.develop !== 'object') {
    throw new GradeError('RECIPE_INVALID', 'recipe.final.develop must be a LightCraft develop snapshot');
  }
  if (!recipe.engine || typeof recipe.engine.version !== 'string') throw new GradeError('RECIPE_INVALID', 'recipe.engine.version is required');
  if (recipe.final.develop.process === undefined) throw new GradeError('RECIPE_INVALID', 'recipe.final.develop.process is required');
  return recipe;
}

export function recipeIdFor({ photoId, name, createdAt }) {
  const h = canonicalize({ photoId, name, createdAt });
  let n = 0;
  for (let i = 0; i < h.length; i++) n = (n * 31 + h.charCodeAt(i)) >>> 0;
  return 'rcp_' + n.toString(36).padStart(7, '0');
}

export function recipeSummary(recipe) {
  return {
    schema: recipe.schema,
    id: recipe.id,
    name: recipe.name,
    created_at: recipe.created_at,
    engine: recipe.engine,
    source: recipe.source,
    intent: recipe.intent,
    delta: recipe.delta ?? [],
    evaluation: recipe.evaluation ?? null,
  };
}
