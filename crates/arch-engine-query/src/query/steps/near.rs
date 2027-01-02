use arch_engine_types::graph::rank::{Ask, By, Ranking};

use super::*;
use crate::query::passages::passages;

pub(super) const SPEC: Spec = Spec {
    first: First::Never,
    required: true,
    evidence: Evidence::None,
};

// @topic query-engine-evaluation
#[derive(Clone, Debug, PartialEq)]
pub struct Args {
    text: String,
    by: By,
    wait: bool,
    alias: String,
}

pub(super) fn parse(arg: Argument<'_>) -> Result<Args, QueryError> {
    arg.check(|value| {
        let blank = |value: Option<&Value>| value.and_then(Value::as_str).is_some_and(is_blank);
        let shape = Kind::Shape(&[
            ("text", Kind::Text),
            ("by", Kind::OneOf(&["words", "meaning"])),
            ("wait", Kind::Flag),
            ("as", Kind::Text),
        ]);
        let named = value.get("text").is_some() && shape.accepts(value);
        (value.is_string() || named)
            && [Some(value), value.get("text"), value.get("as")]
                .into_iter()
                .all(|text| !blank(text))
    })?;
    let plain = arg.required().as_str().map(str::to_string);
    Ok(Args {
        text: plain.or_else(|| arg.text("text")).expect("text"),
        by: match arg.text("by").as_deref() {
            Some("words") => By::Words,
            _ => By::Meaning,
        },
        wait: arg.flag("wait").unwrap_or(false),
        alias: arg.text("as").unwrap_or_else(|| "near".into()),
    })
}

impl Operation for Args {
    fn near_mode(&self) -> Option<By> {
        Some(self.by)
    }

    fn follows(&self) -> Follows {
        Follows::Place
    }

    fn policy(&self, _family: Option<Family>) -> Policy<'_> {
        Policy {
            files_only: true,
            relax: Relax::Nothing,
            hint: NARROW,
            resolution: Resolution::Preserve,
            providers: None,
            scope: Scope::Selected,
            reverse: false,
            starts_from: None,
        }
    }

    fn families(&self, _input: &[Item<'_>], _eligible: &[String]) -> Vec<String> {
        Vec::new()
    }

    fn evaluate<'a>(
        &self,
        cx: &Context<'_, 'a>,
        input: Option<&[Item<'a>]>,
    ) -> Result<Outcome<'a>, QueryError> {
        let input = input.unwrap_or_default();
        let ranking = match cx.store.ranker() {
            Some(ranker) => {
                let ask = Ask {
                    text: &self.text,
                    by: self.by,
                    wait: self.wait,
                };
                let texts: Vec<_> = input
                    .iter()
                    .map(|item| passages(cx.store, ranker, item))
                    .collect();
                ranker.rank(&ask, &texts)
            }
            None => Ranking {
                by: self.by,
                scores: Vec::new(),
                limit: Some(
                    "The rows keep their order: the program that asked can't rank them by text. \
                     `arch-engine query` can."
                        .into(),
                ),
            },
        };
        let by = match ranking.by {
            By::Meaning => "meaning",
            By::Words => "words",
        };
        let scores = ranking
            .scores
            .into_iter()
            .chain(std::iter::repeat_with(|| None));
        let mut ranked = Vec::new();
        let mut rest = Vec::new();
        for (item, score) in input.iter().cloned().zip(scores) {
            let Some(score) = score else {
                rest.push(item);
                continue;
            };
            let attrs = item.attrs.as_ref().and_then(Value::as_object);
            let mut attrs = attrs.cloned().unwrap_or_default();
            let value = (f64::from(score.value) * 10_000.0).round() / 10_000.0;
            for (name, value) in [
                ("score", Value::from(value)),
                ("line", Value::from(score.line)),
                ("by", Value::from(by)),
            ] {
                attrs.insert(format!("{}.{name}", self.alias), value);
            }
            let mut item = item;
            item.to_mut().attrs = Some(Value::Object(attrs));
            ranked.push((score.value, item));
        }
        ranked.sort_by(|(left, _), (right, _)| right.total_cmp(left));
        let gaps = compared_gaps(cx, &format!("{}.score", self.alias), &rest);
        let limit = ranking.limit.into_iter();
        Ok(Outcome::measured(
            ranked
                .into_iter()
                .map(|(_, item)| item)
                .chain(rest)
                .collect(),
            limit
                .map(|detail| limits::limit("", "not-collected", detail))
                .collect(),
            gaps.into_iter().map(|(_, gap)| gap).collect(),
        ))
    }

    fn diagnose(&self, _check: &mut Diagnostics<'_, '_>) -> Result<(), QueryError> {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use arch_engine_engine::graph::Engine;
    use arch_engine_types::graph::rank::{Ask, By, Passages, Ranker, Ranking, Score};
    use arch_engine_types::graph::{ProviderOutput, SnapshotFacts};
    use serde_json::{Value, json};

    use crate::query::{evaluate, recipe, store::Store};

    /// Scores a row by the number that its name ends with.
    struct Numbers;

    impl Ranker for Numbers {
        fn source(&self, _: &str) -> Option<&str> {
            None
        }

        fn rank(&self, ask: &Ask<'_>, items: &[Passages<'_>]) -> Ranking {
            assert_eq!((ask.text, ask.by, ask.wait), ("crop", By::Meaning, true));
            let score = |item: &Passages<'_>| {
                let value = item.text?.rsplit(' ').next()?.parse().ok()?;
                Some(Score { value, line: 8 })
            };
            Ranking {
                by: By::Words,
                scores: items.iter().map(score).collect(),
                limit: Some("Ranked by words.".into()),
            }
        }
    }

    fn ask(ranker: Option<&dyn Ranker>) -> Value {
        let names = ["low 0.5", "none", "first 0.76543", "second 0.76543"];
        let entities = names.map(|name| {
            serde_json::from_value(json!({
                "id": name, "kind": "module", "provider": "fixture", "name": name,
                "location": {"file": "", "line": 1, "column": 1}, "certainty": "syntax",
            }))
            .expect("entity")
        });
        let output = ProviderOutput {
            provider: "fixture".into(),
            entities: entities.into(),
            collected: ["module".into()].into(),
            ..ProviderOutput::default()
        };
        let engine = Engine::new(vec![output], SnapshotFacts::default());
        let store = Store::new(&engine);
        let store = match ranker {
            Some(ranker) => store.with_ranker(ranker),
            None => store,
        };
        let near = json!({"text": "crop", "wait": true, "as": "fit"});
        let steps = recipe::parse_query(&[], &json!([["files"], ["near", near]])).expect("query");
        let result = evaluate::evaluate(&store, &steps).expect("evaluate");
        json!({
            "rows": result.items.iter().map(|i| json!([i.id, i.attrs])).collect::<Vec<_>>(),
            "limits": result.limits.iter().map(|l| &l.detail).collect::<Vec<_>>(),
            "unmeasured": result.unmeasured,
        })
    }

    #[test]
    fn ranks_what_has_a_score_and_keeps_the_rest_behind_it() {
        let fit = |score: f64| json!({"fit.score": score, "fit.line": 8, "fit.by": "words"});
        let gap = json!({"step": 2, "provider": "fixture", "family": null, "name": "fit.score", "ids": ["none"]});
        assert_eq!(
            ask(Some(&Numbers)),
            json!({
                "rows": [
                    ["first 0.76543", fit(0.7654)],
                    ["second 0.76543", fit(0.7654)],
                    ["low 0.5", fit(0.5)],
                    ["none", null],
                ],
                "limits": ["Ranked by words."],
                "unmeasured": [gap],
            })
        );
    }

    #[test]
    fn without_a_ranker_the_rows_stay_as_they_are_and_a_limit_says_so() {
        // `files` gives its rows by file and ID.
        let ids = ["first 0.76543", "low 0.5", "none", "second 0.76543"];
        let gap = json!({"step": 2, "provider": "fixture", "family": null, "name": "fit.score", "ids": ids});
        assert_eq!(
            ask(None),
            json!({
                "rows": ids.map(|id| json!([id, null])),
                "limits": ["The rows keep their order: the program that asked can't rank them by text. `arch-engine query` can."],
                "unmeasured": [gap],
            })
        );
    }

    #[test]
    fn refuses_invalid_arguments_and_the_first_place() {
        let parse = |steps: Value| recipe::parse_query(&[], &steps);
        for argument in [json!("find"), json!({"text": "find", "by": "words"})] {
            assert!(parse(json!([["files"], ["near", argument]])).is_ok());
        }
        for argument in [
            json!(" "),
            json!({"by": "words"}),
            json!({"text": ""}),
            json!({"text": "find", "by": "title"}),
            json!({"text": "find", "extra": true}),
            json!({"text": "find", "as": " "}),
        ] {
            let error = parse(json!([["files"], ["near", argument]])).unwrap_err();
            assert_eq!(error.code, "invalid-step", "{argument}");
        }
        assert_eq!(
            parse(json!([["near", "find"]])).unwrap_err().code,
            "invalid-step"
        );
    }
}
