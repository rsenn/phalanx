let counter = 0;
const cfg = { step: 2 };
function bump(n) {
  counter = counter + n * cfg.step;
  return counter;
}
function show() {
  return counter;
}
console.log(bump(1), show());
