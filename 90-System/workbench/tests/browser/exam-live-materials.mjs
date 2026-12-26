// Hand-authored synthetic source slides. No private files or provider responses.
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { officeSample, SOURCE } from "../fixtures/stage2-dataset.mjs";

const subjects = {
  math: {
    code: "MATH",
    name: "数学 · Quantitative methods",
    topics: ["Linear models", "Quadratic optimisation"],
    excluded: "Integration and trigonometry",
    course: [
      "Topic 1. Linear models. A line through two points with distinct x coordinates has slope m=(y2-y1)/(x2-x1). Its equation is y=mx+c, with c=y1-mx1. The slope is the change in output per unit of input. A subscription costing 6 credits plus 2 per session has points (0,6), (2,10), (5,16). In a graph put sessions on the horizontal axis and cost in credits on the vertical axis. Compare two tariffs by equating costs and checking the feasible domain.",
      "Topic 2. Quadratic optimisation. For f(x)=ax^2+bx+c with a nonzero, completing the square gives a(x-h)^2+k, where h=-b/(2a) and k=f(h). The vertex is a maximum if a is negative and a minimum if a is positive. On a closed interval compare feasible vertex and endpoints. The graph of 9-(x-3)^2 passes through (0,0), (1,5), (2,8), (3,9), (4,8), (5,5), (6,0). Distinguish the input at the optimum from the optimum value.",
    ],
    mock: [
      "Section A. Two single-answer questions, 2 marks each. Q1. A lift rises from 8 m to 26 m in 6 s at constant speed. Select its speed in m/s: 2, 3, 4 or 6. Q2. Select the vertex of y=(x+1)^2+4: (-1,4), (1,4), (4,1) or (-4,1).",
      "Section B. One structured problem, 8 marks. A hatch has vertical clearance y=16-(x-4)^2 metres at horizontal position x from 0 to 8 metres. Its plotted points are (0,0), (2,12), (4,16), (6,12), (8,0). (a) Locate the maximum clearance and justify it algebraically [4]. (b) Determine the horizontal span where clearance is at least 12 metres [4]. Include a labelled graph and show intermediate reasoning.",
    ],
  },
  economics: {
    code: "ECON",
    name: "经济学 · Market decisions",
    topics: ["Market equilibrium", "Price ceilings"],
    excluded: "Taxes and international trade",
    course: [
      "Topic 1. Market equilibrium. A competitive market clears where quantity demanded equals quantity supplied. With inverse demand P=18-2Q and inverse supply P=3+Q, equating prices yields Q=5 and P=8. Plot quantity in units per week horizontally and price in credits per unit vertically. Demand passes through (0,18), (5,8), (9,0). Supply passes through (0,3), (5,8), (9,12). At a lower price, buyers demand more than sellers offer.",
      "Topic 2. Price ceilings. A legal maximum price below equilibrium is binding. At a binding ceiling Pc, a shortage equals Qd(Pc)-Qs(Pc). Actual sales cannot exceed the smaller quantity. For demand Qd=24-2P and supply Qs=3P-6, the market clears at P=6 and Q=12. A ceiling of 4 implies demand 16, supply 6 and a shortage of 10. Depict the ceiling as a horizontal line across the inverse supply and demand curves. A maximum above equilibrium leaves the market outcome unchanged.",
    ],
    mock: [
      "Section A. Two single-answer questions, 2 marks each. Q1. Market demand is Qd=36-P and supply is Qs=2P. The clearing price is one of 9, 12, 15 or 18 credits. Q2. At a price ceiling of 7 credits, 31 units are wanted and 23 offered. Choose the shortage in units: 4, 7, 8 or 54.",
      "Section B. One structured problem, 8 marks. Weekly ticket demand is P=20-Q and supply is P=2+Q. A legal maximum of 8 credits is introduced. (a) Use the labelled inverse demand and supply graph to solve for the clearing price and volume [4]. (b) Calculate any shortage and discuss rationing in 40 to 60 words [4]. Include quantity on the horizontal axis, price vertically and a horizontal ceiling line. Show intermediate reasoning.",
    ],
  },
};

// Expand the existing Office upload fixture so each source page is addressable.
function deck(slides) {
  const parts = unzipSync(officeSample("pptx"));
  const expand = (file, pattern) => {
    parts[file] = strToU8(
      strFromU8(parts[file]).replace(pattern, (match) =>
        slides
          .map((_, i) =>
            match
              .replace("first", "rId" + (i + 1))
              .replace("100", String(256 + i))
              .replace("slide1.xml", "slide" + (i + 1) + ".xml"),
          )
          .join(""),
      ),
    );
  };
  expand("ppt/presentation.xml", /<p:sldId [^>]+\/>/);
  expand("ppt/_rels/presentation.xml.rels", /<Relationship [^>]+\/>/);
  const template = strFromU8(parts["ppt/slides/slide1.xml"]);
  slides.forEach((text, index) => {
    const escaped = text
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;");
    parts["ppt/slides/slide" + (index + 1) + ".xml"] = strToU8(
      template.replace(SOURCE, () => escaped),
    );
  });
  return zipSync(parts);
}

export function examMaterials(subject, mode) {
  const { code, name, topics, excluded, course, mock } = subjects[subject];
  const scope =
    "Two assessed topics only: " +
    topics.join(" and ") +
    ". Excluded: " +
    excluded +
    ".";
  const files = [
    ...(mode === "mock"
      ? [
          {
            role: "mock",
            filename: code + " 参考模考 卷一.pptx",
            slides: [
              "Synthetic specimen. 25 minutes, 12 marks. Section A: 2 single-answer MCQs worth 2 marks each. Section B: 1 structured graph problem worth 8 marks with two 4-mark parts. English questions with bilingual English and Chinese explanations. " +
                scope,
              ...mock,
            ],
          },
        ]
      : []),
    {
      role: "course",
      filename: code + " 课程讲义 两个主题.pptx",
      slides: [
        "Synthetic revision course. " +
          scope +
          " Each topic is a separate chapter with a labelled graph, a formula, a worked example and an independent practice problem. English questions and bilingual English and Chinese explanations.",
        ...course,
      ],
    },
  ];
  return {
    code,
    name,
    topics,
    excluded,
    files: files.map((f) => ({ ...f, bytes: deck(f.slides) })),
  };
}
