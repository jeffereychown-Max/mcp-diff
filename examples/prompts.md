# Example prompts for mcp-diff

## Basic diff

```
Diff these two strings with default 3-line context:

A:
function hello() {
  return "world";
}

B:
function hello(name) {
  return `hello, ${name}`;
}
```

## Apply a patch

```
Apply this patch to my code:

<paste unified diff>

Source:
<paste original>
```

## Three-way merge

```
Three-way merge with these inputs:
- BASE: <original code>
- A (my edit): <changed version>
- B (teammate's edit): <other changed version>

Flag any conflicts.
```

## Compare local files

```
Compare /Users/me/project/old.js and /Users/me/project/new.js.
```

```
What changed between /tmp/config-v1.json and /tmp/config-v2.json?
```

## Summarize a diff

```
Here's a 500-line patch. Summarize: how many lines added/removed and which files are affected?
<paste diff>
```

## Structured diff (for LLM reasoning)

```
Give me a structured JSON diff between these two configs so you can reason about each change:

A: <config A>
B: <config B>
```

## Composing tools

```
1. Diff the two API specs at /tmp/api-v1.yaml and /tmp/api-v2.yaml.
2. Summarize the diff.
3. Then apply the resulting patch to /tmp/api-v3.yaml and tell me if it conflicts.
```

```
Three-way merge between BASE, A, B — then summarize how many lines changed.
```
