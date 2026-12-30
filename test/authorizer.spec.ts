import { Readable } from "stream";
import { ServiceBroker } from "moleculer";
import { Authorizer } from "../src/mixins";

describe("Authorizer", () => {
	const broker = new ServiceBroker({ logger: false });
	broker.createService({
		name: "things",
		mixins: [Authorizer({ whitelist: ["things.open"] })],
		actions: {
			open: () => "open",
			closed: () => "closed",
		},
	});
	beforeAll(() => broker.start());
	afterAll(() => broker.stop());

	it("lets a whitelisted action through without authorization", async () => {
		expect(await broker.call("things.open")).toBe("open");
	});

	it("refuses any other action with a 403", async () => {
		await expect(broker.call("things.closed")).rejects.toMatchObject({ code: 403, type: "E_NOT_AUTHORIZED" });
	});

	it("lets an authorized action through", async () => {
		const meta = { authorizer: { actions: ["things.closed"] } };
		expect(await broker.call("things.closed", {}, { meta })).toBe("closed");
	});

	it("does not authorize an action the key does not list", async () => {
		const meta = { authorizer: { actions: ["things.other"] } };
		await expect(broker.call("things.closed", {}, { meta })).rejects.toMatchObject({ code: 403 });
	});
});

describe("Authorizer implies", () => {
	const broker = new ServiceBroker({ logger: false });
	broker.createService({
		name: "drawer",
		mixins: [
			Authorizer({
				whitelist: ["drawer.open"],
				implies: {
					"drawer.jobStatus": "drawer.draw",
					"drawer.jobResult": ["drawer.draw", "drawer.view"],
					"drawer.draw": "drawer.admin",
					"__proto__": "drawer.draw",
					"toString": "drawer.draw",
				} as Record<string, string | string[]>,
			}),
		],
		actions: {
			open: () => "open",
			draw: () => "draw",
			admin: () => "admin",
			jobStatus: () => "status",
			jobResult: () => "result",
			jobEvents: () => "events",
			constructor: () => "ctor",
		},
	});
	beforeAll(() => broker.start());
	afterAll(() => broker.stop());
	const call = (action: string, actions: string[]) => broker.call(action, {}, { meta: { authorizer: { actions } } });

	it("allows the action itself", async () => {
		expect(await call("drawer.jobStatus", ["drawer.jobStatus"])).toBe("status");
	});
	it("allows through an implied permission", async () => {
		expect(await call("drawer.jobStatus", ["drawer.draw"])).toBe("status");
	});
	it("allows through any permission of an array", async () => {
		expect(await call("drawer.jobResult", ["drawer.view"])).toBe("result");
		expect(await call("drawer.jobResult", ["drawer.draw"])).toBe("result");
	});
	it("refuses an action that is not implied", async () => {
		await expect(call("drawer.jobEvents", ["drawer.draw"])).rejects.toMatchObject({ code: 403, type: "E_NOT_AUTHORIZED" });
		await expect(call("drawer.jobStatus", ["drawer.view"])).rejects.toMatchObject({ code: 403 });
	});
	it("is not transitive", async () => {
		await expect(call("drawer.jobStatus", ["drawer.admin"])).rejects.toMatchObject({ code: 403 });
		expect(await call("drawer.draw", ["drawer.admin"])).toBe("draw");
	});
	it("keeps the whitelist", async () => {
		expect(await broker.call("drawer.open")).toBe("open");
	});
	it("ignores prototype keys and non-string permissions", async () => {
		await expect(call("drawer.constructor", ["drawer.draw"])).rejects.toMatchObject({ code: 403 });
		const b = new ServiceBroker({ logger: false });
		b.createService({
			name: "x",
			mixins: [Authorizer({ implies: { "x.a": [1, null, {}] } as unknown as Record<string, string[]> })],
			actions: { a: () => "a" },
		});
		await b.start();
		await expect(b.call("x.a", {}, { meta: { authorizer: { actions: ["1", "null", "[object Object]"] } } })).rejects.toMatchObject({ code: 403 });
		await b.stop();
	});
	it("behaves as before without implies", async () => {
		const b = new ServiceBroker({ logger: false });
		b.createService({ name: "y", mixins: [Authorizer()], actions: { a: () => "a" } });
		await b.start();
		await expect(b.call("y.a", {}, { meta: { authorizer: { actions: ["drawer.draw"] } } })).rejects.toMatchObject({ code: 403 });
		expect(await b.call("y.a", {}, { meta: { authorizer: { actions: ["y.a"] } } })).toBe("a");
		await b.stop();
	});
});

describe("Authorizer conditions", () => {
	const broker = new ServiceBroker({ logger: false });
	broker.createService({
		name: "files",
		mixins: [
			Authorizer({
				whitelist: ["files.ping"],
				implies: { "files.status": "files.export" },
			}),
		],
		actions: {
			ping: () => "ping",
			export: () => "ok",
			status: () => "ok",
		},
	});
	beforeAll(() => broker.start());
	afterAll(() => broker.stop());

	const call = (actions: string[], params: unknown, action = "files.export", meta: object = {}) =>
		broker.call(action, params, { meta: { ...meta, authorizer: { actions } } });
	const allows = async (...args: Parameters<typeof call>) => expect(await call(...args)).toBe("ok");
	const refuses = async (...args: Parameters<typeof call>) =>
		expect(call(...args)).rejects.toMatchObject({ code: 403, type: "E_NOT_AUTHORIZED" });

	it("allows any of the listed values only", async () => {
		const actions = ["files.export?format=csv,json"];
		await allows(actions, { format: "csv" });
		await allows(actions, { format: "json", other: 1 });
		await refuses(actions, { format: "xml" });
		await refuses(actions, { format: "csv,json" });
	});

	it("requires every field", async () => {
		const actions = ["files.export?format=csv&compressed=true"];
		await allows(actions, { format: "csv", compressed: true });
		await refuses(actions, { format: "csv", compressed: false });
		await refuses(actions, { format: "csv" });
	});

	it("allows when any entry matches", async () => {
		const actions = ["files.export?format=csv", "files.export?format=json"];
		await allows(actions, { format: "json" });
		await refuses(actions, { format: "xml" });
	});

	it("keeps the plain permission unconditional", async () => {
		await allows(["files.export?format=csv", "files.export"], { format: "xml" });
		await allows(["files.export?format=csv"], { format: "csv" });
		await refuses(["files.export?format=csv"], {});
	});

	it("compares strings, numbers and booleans as strings", async () => {
		const actions = ["files.export?v=1,false,null,[object+Object]"];
		await allows(actions, { v: 1 });
		await allows(actions, { v: "1" });
		await allows(actions, { v: false });
		await refuses(actions, { v: null });
		await refuses(actions, { v: ["1"] });
		await refuses(actions, { v: {} });
	});

	it("reads own properties only", async () => {
		await allows(["files.export?format=csv"], { format: "csv" });
		await refuses(["files.export?format=csv"], Object.create({ format: "csv" }));
	});

	it("percent-decodes like a query string", async () => {
		const actions = ["files.export?file%20name=a%2Cb%26c+d"];
		await allows(actions, { "file name": "a,b&c d" });
		await refuses(actions, { "file name": "a" });
	});

	it("never matches an empty or malformed condition", async () => {
		const params = { format: "csv", "": "csv", forma: "format", empty: "" };
		await allows(["files.export?format=csv"], params);
		for (const condition of ["", "format", "=csv", "format=", "empty=", "format=csv,", "format=csv&", "format=csv,%E0%A4%A", "%=csv"])
			await refuses([`files.export?${condition}`], params);
	});

	it("checks an implied permission against the called action's arguments", async () => {
		const actions = ["files.export?format=csv"];
		await allows(actions, { format: "csv" }, "files.status");
		await refuses(actions, { format: "xml" }, "files.status");
	});

	it("checks meta.$params for a streamed call, and only then", async () => {
		const actions = ["files.export?format=csv"];
		await allows(actions, Readable.from(["x"]), "files.export", { $params: { format: "csv" } });
		await refuses(actions, Readable.from(["x"]), "files.export", { $params: { format: "xml" } });
		await refuses(actions, Readable.from(["x"]));
		await refuses(actions, { format: "xml" }, "files.export", { $params: { format: "csv" } });
	});

	it("never matches when actions is not an array, and ignores non-string items", async () => {
		for (const actions of ["files.export", "files.export?format=csv"])
			await refuses(actions as unknown as string[], { format: "csv" });
		const mixed = [1, null, {}, "files.export?format=csv"] as unknown as string[];
		await allows(mixed, { format: "csv" });
		await refuses(mixed, { format: "xml" });
	});

	it("checks the values left by the validator", async () => {
		const b = new ServiceBroker({ logger: false });
		b.createService({
			name: "files",
			mixins: [Authorizer()],
			actions: {
				export: {
					params: {
						format: { type: "string", default: "csv", optional: true },
						copies: { type: "number", convert: true, optional: true },
					},
					handler: () => "ok",
				},
			},
		});
		await b.start();
		const run = (condition: string, params: object) =>
			b.call("files.export", params, { meta: { authorizer: { actions: [`files.export?${condition}`] } } });
		expect(await run("format=csv", {})).toBe("ok");
		await expect(run("format=json", {})).rejects.toMatchObject({ code: 403 });
		expect(await run("copies=7", { copies: "007" })).toBe("ok");
		await expect(run("copies=007", { copies: "007" })).rejects.toMatchObject({ code: 403 });
		await b.stop();
	});

	it("keeps the whitelist", async () => {
		expect(await broker.call("files.ping")).toBe("ping");
		await allows(["files.export?format=csv"], { format: "csv" });
	});
});
