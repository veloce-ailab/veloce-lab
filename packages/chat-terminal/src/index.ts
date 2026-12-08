import { Context, Session } from "yumeri";
import "@velocelab/dashboard";
import "@velocelab/sidebar";
import "@velocelab/advanced-chat";
import "@velocelab/connector";
import "@velocelab/database-core";

export const depend = ["dashboard", "sidebar", "advanced-chat", "database"];
export const provide = ["chat-terminal"];

export function registerTerminalRoutes(ctx: Context) {
  const db = ctx.component.database;
  const body = async (session: Session) =>
    (await session.parseRequestBody()) as Record<string, unknown>;

  const terminalTask = async (
    session: Session,
    userId: number,
    deviceId: string,
    action: string,
    payload: Record<string, unknown>,
  ) => {
    const connector = ((ctx.component as any)?.connector ??
      (ctx as any).getComponent?.("connector")) as
      | {
          execute(
            userId: number,
            action: string,
            input: Record<string, unknown>,
          ): Promise<unknown>;
        }
      | undefined;
    if (!connector) {
      session.status = 502;
      session.respond({ error: "Connector service is not available" }, "json");
      return;
    }
    try {
      const result = await connector.execute(userId, action, {
        ...payload,
        device_id: deviceId.trim(),
      });
      session.respond(result, "json");
    } catch (error) {
      session.status = 502;
      session.respond(
        { error: error instanceof Error ? error.message : String(error) },
        "json",
      );
    }
  };

  const terminalDevice = async (session: Session, value: unknown) => {
    const current = session.properties.user as { id?: number } | undefined;
    const deviceId = String(value ?? "").trim();
    if (current?.id === undefined) {
      session.status = 401;
      session.respond({ error: "Unauthorized" }, "json");
      return undefined;
    }
    if (!deviceId) {
      session.status = 400;
      session.respond({ error: "A connected device is required" }, "json");
      return undefined;
    }
    const device: any = await db.selectOne("advanced_chat_connector_devices", {
      id: deviceId,
      user_id: current.id,
      status: "online",
    });
    if (!device) {
      session.status = 400;
      session.respond({ error: "A connected device is required" }, "json");
      return undefined;
    }
    return { userId: current.id, device };
  };

  ctx
    .route("/api/user/advanced-chat/terminal/open")
    .methods("POST")
    .action(async (session) => {
      const input = await body(session);
      const target = await terminalDevice(session, input.connector_device_id);
      if (!target) return;
      const shell = String(input.shell ?? "")
        .trim()
        .toLowerCase();
      if (
        shell &&
        !["cmd", "powershell", "pwsh", "bash", "zsh", "sh"].includes(shell)
      ) {
        session.status = 400;
        session.respond({ error: "Unsupported terminal shell" }, "json");
        return;
      }
      const cols = Number(input.cols ?? 120) || 120;
      const rows = Number(input.rows ?? 30) || 30;
      if (cols < 0 || rows < 0 || cols > 500 || rows > 200) {
        session.status = 400;
        session.respond(
          { error: "Terminal dimensions are out of range" },
          "json",
        );
        return;
      }
      await terminalTask(
        session,
        target.userId,
        target.device.id,
        "terminal_open",
        {
          workspace_path: String(input.connector_workspace_path ?? "").trim(),
          ...(shell ? { shell } : {}),
          cols,
          rows,
        },
      );
    });

  ctx
    .route("/api/user/advanced-chat/terminal/input")
    .methods("POST")
    .action(async (session) => {
      const input = await body(session);
      const target = await terminalDevice(session, input.connector_device_id);
      if (!target) return;
      const terminalId = String(input.terminal_id ?? "").trim();
      const data = String(input.data ?? "");
      if (
        !terminalId ||
        terminalId.length > 80 ||
        !/^[A-Za-z0-9+/=_-]*$/.test(data)
      ) {
        session.status = 400;
        session.respond({ error: "Invalid terminal input" }, "json");
        return;
      }
      try {
        if (Buffer.from(data, "base64").byteLength > 8192) throw Error();
      } catch {
        session.status = 400;
        session.respond({ error: "Terminal input is too large" }, "json");
        return;
      }
      await terminalTask(
        session,
        target.userId,
        target.device.id,
        "terminal_input",
        {
          terminal_id: terminalId,
          data,
        },
      );
    });

  ctx
    .route("/api/user/advanced-chat/terminal/output")
    .methods("GET")
    .action(async (session) => {
      const query = new URL(session.client.req?.url ?? "/", "http://localhost")
        .searchParams;
      const target = await terminalDevice(
        session,
        query.get("connector_device_id"),
      );
      if (!target) return;
      const terminalId = String(query.get("terminal_id") ?? "").trim();
      const offset = Number(query.get("offset") ?? 0);
      if (
        !terminalId ||
        terminalId.length > 80 ||
        !Number.isSafeInteger(offset) ||
        offset < 0
      ) {
        session.status = 400;
        session.respond({ error: "Invalid terminal query" }, "json");
        return;
      }
      await terminalTask(
        session,
        target.userId,
        target.device.id,
        "terminal_read",
        {
          terminal_id: terminalId,
          offset,
        },
      );
    });

  for (const [path, action] of [
    ["resize", "terminal_resize"],
    ["close", "terminal_close"],
  ] as const) {
    ctx
      .route(`/api/user/advanced-chat/terminal/${path}`)
      .methods("POST")
      .action(async (session) => {
        const input = await body(session);
        const target = await terminalDevice(session, input.connector_device_id);
        if (!target) return;
        const terminalId = String(input.terminal_id ?? "").trim();
        if (!terminalId || terminalId.length > 80) {
          session.status = 400;
          session.respond({ error: "Terminal id is required" }, "json");
          return;
        }
        if (path === "resize") {
          const cols = Number(input.cols ?? 120) || 120;
          const rows = Number(input.rows ?? 30) || 30;
          if (cols < 0 || rows < 0 || cols > 500 || rows > 200) {
            session.status = 400;
            session.respond(
              { error: "Terminal dimensions are out of range" },
              "json",
            );
            return;
          }
          await terminalTask(session, target.userId, target.device.id, action, {
            terminal_id: terminalId,
            cols,
            rows,
          });
        } else {
          await terminalTask(session, target.userId, target.device.id, action, {
            terminal_id: terminalId,
          });
        }
      });
  }
}

export function apply(ctx: Context) {
  ctx.component.dashboard.addEntry({
    dev: new URL("../frontend/index.tsx", import.meta.url).pathname,
    prod: new URL("./frontend/chat-terminal.js", import.meta.url).pathname,
    plugin: "chat-terminal",
  });
  registerTerminalRoutes(ctx);
}
