import { expect, request, test, type Page } from "@playwright/test";
import {
  BACKEND_URL,
  chooseMoreOption,
  createDiagramViaApi,
  createUser,
  entityNodes,
  failOnPageErrors,
  loggedInContext,
  openDiagram,
  shareViaApi,
  type User,
} from "./support";

const entity = (id: string, name: string, x: number) => ({
  id,
  type: "entityNode",
  position: { x, y: 0 },
  data: {
    name,
    fields: [{ id: `${id}-pk`, name: "id", type: "INT", pk: true, notNull: true }],
  },
});

const GENERATED = {
  diagramName: "Biblioteca",
  nodes: [entity("gen-a", "livro", 0), entity("gen-b", "autor", 320), entity("gen-c", "leitor", 640)],
  edges: [],
};

const SQL = `
CREATE TABLE produto (id INT NOT NULL PRIMARY KEY, nome VARCHAR(80));
CREATE TABLE categoria (id INT NOT NULL PRIMARY KEY);
`;

const JSON_DIAGRAM = {
  diagramName: "Importado de JSON",
  nodes: [entity("json-a", "fornecedor", 0)],
  edges: [],
};

async function saveOpenAIKey(user: User) {
  const api = await request.newContext({ baseURL: BACKEND_URL, extraHTTPHeaders: { Authorization: `Bearer ${user.token}` } });
  expect((await api.put(`/user/${user.id}`, { multipart: { openaiToken: "sk-teste-e2e" } })).ok()).toBe(true);
  await api.dispose();
}

async function importFile(page: Page, name: string, mimeType: string, content: string) {
  await chooseMoreOption(page, "Importar");
  const chooserPromise = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Continuar" }).click();
  const chooser = await chooserPromise;
  await chooser.setFiles({ name, mimeType, buffer: Buffer.from(content) });
}

const drawer = (page: Page) => page.locator(".ant-drawer").filter({ hasText: "Histórico de versões" });
const items = (page: Page) => drawer(page).getByTestId("version-item");
const table = (page: Page, name: string) => page.locator(`input[value="${name}"]`);

test("geração por IA e importação são gravadas no servidor e todos os colaboradores recarregam o mesmo estado", async ({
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
  await expect(table(editorPage, "leitor")).toBeVisible();

  await importFile(page, "loja.sql", "application/sql", SQL);
  await expect(page.getByText("SQL importado: 2 tabelas e 0 relacionamentos")).toBeVisible();
  await expect(entityNodes(page)).toHaveCount(2);

  await expect(editorPage.getByText(/importou um arquivo e substituiu o diagrama/)).toBeVisible();
  await expect(entityNodes(editorPage)).toHaveCount(2);
  await expect(table(editorPage, "produto")).toBeVisible();
  await expect(table(editorPage, "livro")).toHaveCount(0);

  await importFile(page, "diagrama.json", "application/json", JSON.stringify(JSON_DIAGRAM));
  await expect(page.getByText(/Diagrama importado com sucesso/)).toBeVisible();
  await expect(entityNodes(page)).toHaveCount(1);
  await expect(entityNodes(editorPage)).toHaveCount(1);
  await expect(table(editorPage, "fornecedor")).toBeVisible();

  await page.getByRole("button", { name: "Histórico" }).click();
  await expect(items(page)).toHaveCount(4);
  await expect(items(page).nth(0)).toContainText("Antes da importação JSON");
  await expect(items(page).nth(0)).toContainText("2 tabelas");
  await expect(items(page).nth(1)).toContainText("Antes da importação SQL");
  await expect(items(page).nth(1)).toContainText("3 tabelas");
  await expect(items(page).nth(2)).toContainText("Antes da geração por IA");
  await expect(items(page).nth(2)).toContainText("Backup");
  await expect(items(page).nth(2)).toContainText("1 tabela");
  await expect(items(page).nth(3)).toContainText("Salvamento automático");

  const reloaded = await (await loggedInContext(browser, editor)).newPage();
  await openDiagram(reloaded, diagramId);
  await expect(entityNodes(reloaded)).toHaveCount(1);
  await expect(table(reloaded, "fornecedor")).toBeVisible();

  assertNoErrors();
});
