const database = "src/store/db.ts";

module.exports = {
  gating: ["ui-never-reaches-store"],
  failOn: { incomplete: true },
  rules: [{
    id: "ui-never-reaches-store",
    minPopulation: 1,
    scope: (open) => open.files("src/ui/**"),
    target: (open) => open.files(database),
    anchors: { write: (open) => open.files(database).declarations({ name: "writeRecord" }) },
    locations: [database],
    check(_subjects, view, { write }) {
      return view.query().files("src/ui/**").reachable({ typeOnly: false }).files(write.location.file).all().items
        .map((module) => ({
          ruleId: "ui-never-reaches-store",
          what: `UI transitively reaches ${module.location.file}`,
          why: "UI code must not write storage.",
          how: "Pass the result back to the caller instead.",
          source: { filePath: module.location.file, line: module.location.line },
        }));
    },
  }],
};
