import assert from "node:assert/strict";

const outgoing = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  if (
    input !== "https://api.github.com/repos/KohliNaman/hither-private/issues"
  ) {
    return await outgoing(input, init);
  }
  const issue = JSON.parse(init.body);
  assert.equal(init.method, "POST", "Feedback creates an issue");
  assert.equal(
    init.headers.Authorization,
    "Bearer fixture-feedback-token",
    "Only the Worker credential authenticates to GitHub"
  );
  assert.deepEqual(issue.labels, ["agent-report"]);
  assert.match(
    issue.body,
    /Agent: anonymous/,
    "The Worker identifies the agent type"
  );
  assert.match(
    issue.body,
    /Client: feedback-test 1/,
    "The Worker includes the MCP client version"
  );
  assert.match(
    issue.body,
    /\[redacted link\]/,
    "The Worker scrubs setup links"
  );
  assert.doesNotMatch(
    JSON.stringify(issue),
    /synthetic-secret|hither_at_|hither_rt_/,
    "Credentials never reach GitHub"
  );
  return Response.json(
    { html_url: "https://github.com/private/issue" },
    { status: 201 }
  );
};
