import { Context, Errors, ServiceSchema } from "moleculer";
const {MoleculerError} = Errors;

export interface AuthorizerOptions {
  /** Actions (`"<service>.<rawName>"`) callable without authorization. */
  whitelist?: string[]
  /**
   * Key: the action being called. Value: permission(s) that ALSO allow it
   * (any one suffices). One level only: an implied permission does not imply others.
   */
  implies?: Record<string, string | string[]>
}

type Schema = Omit<ServiceSchema<Settings>, "name">;

interface Meta {
  authorizer: {
    actions: Array<string>
  }
  $params?: unknown
}

interface Settings {
  authorizer: {
    whitelist: [string]
  }
}

// Query-string decoding; throws on a malformed escape.
const decode = (text: string) => decodeURIComponent(text.replace(/\+/g, " "));

// "field=a,b&other=c": every field must hold one of its values. Anything empty or malformed never matches.
function matches(condition: string, values: unknown): boolean {
	if (typeof values !== "object" || values === null) return false;
	try {
		return condition.split("&").every((pair) => {
			const at = pair.indexOf("=");
			const field = decode(pair.slice(0, at));
			const allowed = pair.slice(at + 1).split(",").map(decode);
			if (at < 0 || !field || allowed.includes("") || !Object.prototype.hasOwnProperty.call(values, field)) return false;
			const value = (values as Record<string, unknown>)[field];
			return ["string", "number", "boolean"].includes(typeof value) && allowed.includes(String(value));
		});
	} catch {
		return false;
	}
}

// Whether the key holds the permission, plain or through a condition matching the call's values.
function holds(actions: string[] | undefined, permission: string, values: unknown): boolean {
	if (!Array.isArray(actions)) return false;
	if (actions.includes(permission)) return true;
	const prefix = `${permission}?`;
	return actions.some((entry) =>
		typeof entry === "string" && entry.startsWith(prefix) && matches(entry.slice(prefix.length), values));
}

export default function Authorizer(opts?: AuthorizerOptions): Schema {
	// Normalised once: own properties only, so "__proto__"/"toString" never match.
	const implied = new Map<string, string[]>();
	if (opts?.implies && typeof opts.implies === "object") {
		for (const key of Object.keys(opts.implies)) {
			const value = opts.implies[key];
			const list = (Array.isArray(value) ? value : [value]).filter((p) => typeof p === "string");
			if (list.length) implied.set(key, list);
		}
	}

	return {
		settings: {
			authorizer: opts
		},

		hooks: {
			before: {
				"*": async function (this: Schema, ctx: Context<unknown, Meta>) {
					const action = `${ctx.action?.service?.name}.${ctx.action?.rawName}`;
					if (
						this.settings?.authorizer?.whitelist?.indexOf?.(action) >
            -1
					)
						return;

					const actions = ctx.meta.authorizer?.actions;
					// A streamed call has its request parameters in meta (moleculer-web).
					const stream = typeof (ctx.params as { pipe?: unknown } | null)?.pipe === "function";
					const values = stream ? ctx.meta.$params : ctx.params;

					// If unauthenticated or unauthorized, return 403
					if ([action, ...(implied.get(action) ?? [])].some((p) => holds(actions, p, values)))
						return;
					throw new MoleculerError(
						"Action not authorized.",
						403,
						"E_NOT_AUTHORIZED"
					);
				},
			},
		},
	};
}
