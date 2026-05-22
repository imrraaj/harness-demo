import { MockActivityEnvironment } from "@temporalio/testing";
import assert from "assert";
import { describe, it } from "mocha";
import * as activities from "../activities";

describe("arithmetic activities", () => {
    it("adds numbers", async () => {
        const env = new MockActivityEnvironment();
        const result = await env.run(activities.addNumbers, { a: 2, b: 3 });
        assert.equal(result, 5);
    });

    it("multiplies numbers", async () => {
        const env = new MockActivityEnvironment();
        const result = await env.run(activities.multiplyNumbers, { a: 4, b: 5 });
        assert.equal(result, 20);
    });

    it("subtracts numbers", async () => {
        const env = new MockActivityEnvironment();
        const result = await env.run(activities.subtractNumbers, { a: 8, b: 3 });
        assert.equal(result, 5);
    });

    it("divides numbers", async () => {
        const env = new MockActivityEnvironment();
        const result = await env.run(activities.divideNumbers, { a: 8, b: 2 });
        assert.equal(result, 4);
    });
});
