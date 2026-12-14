// Run: node tests/js/recipe-cart.test.js [recipe-folder]   (no dependencies)
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const RC = require('../../frontend/recipe-cart.js');

const staples = ['Salt and pepper', 'Kosher salt and freshly ground black pepper', '1/2 teaspoon salt, plus more to taste',
  '1 tsp ground cumin', '2 tsp Italian seasoning', '1 Tbsp chili powder', 'Pinch of cayenne', '1 cup water', '2 bay leaves',
  '1/4 tsp red pepper flakes (optional)', '½ tsp smoked paprika'];
const buy = ["Kinder's Salt, Pepper & Garlic rub", '1 red bell pepper, sliced', '1 teaspoon finely chopped fresh oregano',
  '2 cloves garlic', '1 tbsp fresh ginger, grated', '2 jalapeño peppers', 'Tri-tip', '1 cup chicken broth', 'Pepper jack cheese',
  '2 tbsp vegetable oil', 'Fresh rosemary', 'Parsley, for garnish', '1/4 teaspoon finely chopped fresh thyme', 'Sweet onion', '1 lb ground beef', 'Seasoned salt-free blend'];
for (const s of staples) assert.ok(RC.isStaple(s), 'should be staple: ' + s);
for (const s of buy) assert.ok(!RC.isStaple(s), 'should buy: ' + s);

const md = `---\ntags: [dinner]\n---\n# Test Dish\n\nIntro\n\n## Ingredients\n\n**Steak**\n- 1 lb [flank steak](x.md)\n- Salt and pepper\n\n### Sauce\n* 2 tbsp **soy sauce**\n- 1 lb flank steak\n\n## Instructions\n\n- not an ingredient\n`;
const items = RC.parseIngredients(md);
assert.deepStrictEqual(items, [
  { text: '1 lb flank steak', group: 'Steak', staple: false },
  { text: 'Salt and pepper', group: 'Steak', staple: true },
  { text: '2 tbsp soy sauce', group: 'Sauce', staple: false },
]);
assert.strictEqual(RC.noteTitle('Cooking/x.md', md), 'Test Dish');
assert.ok(RC.isRecipeNote('Cooking/x.md', [], md));
assert.ok(RC.isRecipeNote('Other/x.md', ['Recipe'], md));
assert.ok(!RC.isRecipeNote('Other/x.md', ['dinner'], md));
assert.ok(!RC.isRecipeNote('Cooking/Originals/x.md', [], md));
assert.ok(!RC.isRecipeNote('Cooking/Recipe Index.md', [], '# Recipe Index\n\n## Recipes\n'));
const req = RC.buildRequest({ title: 'Test Dish', url: 'https://d/x', items: items.filter(i => !i.staple), skipped: ['Salt and pepper'] });
assert.ok(req.includes('Steak:\n- 1 lb flank steak\nSauce:\n- 2 tbsp soy sauce'));
assert.ok(req.includes("Already on hand, don't add: Salt and pepper."));
console.log('unit tests passed');

const dir = process.argv[2];
if (dir) {
  let n = 0, total = 0, skipped = [];
  for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.md'))) {
    const c = fs.readFileSync(path.join(dir, f), 'utf8');
    if (!RC.isRecipeNote('Cooking/' + f, [], c)) continue;
    n++;
    for (const i of RC.parseIngredients(c)) { total++; if (i.staple) skipped.push(i.text); }
  }
  console.log(`${n} recipe notes, ${total} ingredients, ${skipped.length} treated as on hand:`);
  console.log([...new Set(skipped)].sort().join('\n'));
}
