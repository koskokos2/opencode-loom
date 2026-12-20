"""Exercise the model and alias filters without changing the active composer."""


def check_editor(run, menu, start, plugin, model, tap):
    def enter(text, t):
        return {"type": "type", "text": text, "every": 0.015, "t": t}

    edit = menu + [tap("loom-edit-alias-sample", 1.15)]
    opened = run("alias-edit", edit, plugin=plugin)
    assert "loom-alias-name" in opened and "loom-alias-reasoning-trigger" in opened
    new = menu + [
        tap("loom-add-alias", 1.15),
        tap("loom-alias-name", 1.5),
        enter("Coding", 1.7),
        tap("loom-model-search", 2.1),
        enter(model["name"], 2.35),
    ]
    filtered = run("alias-new", new, plugin=plugin)
    choices = [k for k in filtered if k and k.startswith("loom-model-choice-")]
    assert len(choices) == 1 and filtered[choices[0]]["label"] == model["name"]
    saved = run("alias-added", new + [tap(choices[0], 3), tap("loom-alias-save", 3.5)], plugin=plugin, at=4)
    assert len([k for k in saved if k and k.startswith("loom-edit-alias-")]) == 2
    hidden = run(
        "alias-filter", start + [tap("loom-alias-search", 0.95), enter("absent", 1.25)], plugin=plugin
    )
    assert "loom-alias-sample" not in hidden and "loom-alias-search" in hidden
    selected = run(
        "alias-keyboard",
        start
        + [tap("loom-alias-search", 0.95), enter("Review", 1.25), {"type": "key", "name": "Enter", "t": 1.9}],
        plugin=plugin,
    )
    assert selected["model-name"]["text"] == model["name"]
