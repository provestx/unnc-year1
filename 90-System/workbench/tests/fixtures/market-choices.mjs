// Synthetic wording. Numbers, direction, and the absence of a correct Q2
// are the reported Safari sample. No source documents or real accounts.
function choice(stem, ask, options, correct, working, review) {
  return {
    stem,
    options,
    correct,
    refs: [{ source: 1, page: 1, line: 1 }],
    parts: [
      {
        ask,
        marks: 2,
        answer: options[correct - 1],
        steps: working.map((text) => ({ text, marks: 1 })),
        review,
      },
    ],
  };
}
const first = choice(
  "The price elasticity of demand is -1.60. A seller cuts price by 2.5%.",
  "Estimate the percentage change in total revenue.",
  [
    "A decrease of 1.4%",
    "An increase of 1.4%",
    "An increase of 4%",
    "No change",
  ],
  2,
  [
    "Quantity rises by $1.60 \\times 2.5\\% = 4.0\\%$.",
    "The revenue factor is $0.975 \\times 1.04=1.014$. Revenue rises by 1.4%.",
  ],
  "Multiply price and quantity factors.",
);
const stem =
  "Demand is $Q_d=50-5P$ and supply is $Q_s=5P-10$. A price ceiling of 4 applies.";
const second = choice(
  stem,
  "What is the market outcome?",
  [
    "A shortage of 20 units",
    "A surplus of 12 units",
    "A shortage of 10 units",
    "A surplus of 10 units",
  ],
  1,
  [
    "$Q_d=50-5\\times 4=30$, $Q_s=5\\times 4-10=10$.",
    "The shortage is $30-10=20$ units.",
  ],
  "Use the original quantities at the controlled price.",
);
const old = structuredClone(second);
old.parts[0].answer = old.options[0] = "A shortage of 12 units";
old.parts[0].steps[1].text =
  "No option matches. Instead use $Q_d=42-5P$ and $Q_s=5P-10$. A shortage of 12 units.";

export { choice, first, second, old, stem };

export const shortageAsks = [
  "At a price ceiling of 10, what is the size of the shortage?",
  "At a price ceiling of 10, what is the excess demand?",
  "At a price ceiling of 10, how large is the shortage?",
];
export function marketPair(ask) {
  const stem = "Demand is $Q_d=60-2P$ and supply is $Q_s=2P$.";
  const price = choice(
    stem,
    "At a price ceiling of 10, what price clears the shortage?",
    ["20 credits", "15 credits", "0 credits", "50 credits"],
    2,
    ["Set demand equal to supply.", "$60-2P=2P$ gives $P=15$."],
    "Use the requested measure.",
  );
  const shortage = choice(
    stem,
    ask,
    [
      "A shortage of 20 units",
      "A surplus of 12 units",
      "A shortage of 10 units",
      "A surplus of 10 units",
    ],
    1,
    [
      "At the given price, $Q_d=40$, $Q_s=20$.",
      "The shortage is $40-20=20$ units.",
    ],
    "Check quantities at the ceiling.",
  );
  const missing = structuredClone(shortage);
  missing.parts[0].answer = missing.options[0] = "A shortage of 12 units";
  return { price, shortage, missing };
}
