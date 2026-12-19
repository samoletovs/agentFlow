import { app } from "@azure/functions";
import { privateBlueprintResponse } from "../private-blueprints";

app.http("private-blueprints", {
  methods: ["GET"],
  authLevel: "anonymous",
  route: "private-blueprints",
  handler: async (request) => privateBlueprintResponse(request.headers),
});
