import { expect, request, test, type Page } from "@playwright/test";
import {
  BACKEND_URL,
  createDiagramViaApi,
  createUser,
  entityNodes,
  failOnPageErrors,
  loggedInContext,
  openDiagram,
  shareViaApi,
  type User,
} from "./support";

const entity = (id: string, name: string) => ({
  id,
  type: "entityNode",
  position: { x: id === "gen-a" ? 0 : 320, y: 0 },
  data: {
    name,
    fields: [{ id: `${id}-pk`, name: "id", type: "INT", pk: true, notNull: true }],
  },
});

const GENERATED = {
  diagramName: "Biblioteca",
  nodes: [entity("gen-a", "livro"), entity("gen-b", "autor"), entity("gen-c", "leitor")],
  edges: [],
};

async function saveOpenAIKey(user: User) {
  const api = await request.newContext({ baseURL: BACKEND_URL, extraHTTPHeaders: { Authorization: `Bearer ${user.token}` } });
  expect((await api.put(`/user/${user.id}`, { multipart: { openaiToken: "sk-teste-e2e" } })).ok()).toBe(true);
  await api.dispose();
}

const drawer = (page: Page) => page.locator(".ant-drawer").filter({ hasText: "Histórico de versões" });
const items = (page: Page) => drawer(page).getByTestId("version-item");

test("o diagrama gerado pela IA é gravado no servidor e todos os colaboradores recarregam o mesmo estado", async ({
  browser,
}) => {
  const owner = await createUser("gerador");
  const editor = await createUser("colega");
  await saveOpenAIKey(owner);
  const diagramId = await createDiagramViaApi(owner, "Antes da IA");
  await shareViaApi(owner, diagramId, editor, "EDITOR");

  const page = await (await loggedInContext(browser, owner)).newPage();
  const assertNoErrors = failOnPageErrors(page);
  await openDiagram(page, diagramId);
  await page.getByRole("button", { name: "Adicionar Entidade" }).click();
  await expect(entityNodes(page)).toHaveCount(1);
  await expect(page.getByText(/Salvo às/)).toBeVisible({ timeout: 15_000 });

  const editorPage = await (await loggedInContext(browser, editor)).newPage();
  await openDiagram(editorPage, diagramId);
  await expect(entityNodes(editorPage)).toHaveCount(1);

  await page.route("**/openai/generate-diagram", (route) =>
    route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify(GENERATED) }),
  );

  await page.getByRole("button", { name: "Gerar com IA" }).click();
  await page.getByLabel("Descrição do banco de dados").fill("uma biblioteca com livros, autores e leitores");
  await page.getByRole("button", { name: "Gerar diagrama" }).click();

  await expect(page.getByText(/Diagrama gerado com sucesso/)).toBeVisible();
  await expect(entityNodes(page)).toHaveCount(3);

  await expect(editorPage.getByText(/substituiu o diagrama por um gerado pela IA/)).toBeVisible();
  await expect(entityNodes(editorPage)).toHaveCount(3);
  await expect(editorPage.locator('input[value="leitor"]')).toBeVisible();

  await page.getByRole("button", { name: "Histórico" }).click();
  const backup = items(page).filter({ hasText: "Antes da geração por IA" });
  await expect(backup).toHaveCount(1);
  await expect(backup).toContainText("Backup");
  await expect(backup).toContainText("1 tabela");

  const reloaded = await (await loggedInContext(browser, editor)).newPage();
  await openDiagram(reloaded, diagramId);
  await expect(entityNodes(reloaded)).toHaveCount(3);

  assertNoErrors();
});
