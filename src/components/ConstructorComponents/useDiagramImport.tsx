import { Modal, message } from "antd";
import { useState } from "react";

import type { CustomNode, Field } from "../../types/diagramER";
import type { ReplaceContent } from "../../services/versionsService";
import { parseSqlToDiagram, SqlImportError } from "../../utils/sqlImport";
import { ensurePrimaryKey, pkFixMessage } from "../../utils/primaryKey";
import { dedupeNodeNames, renameMessage } from "../../utils/entityNames";
import { dedupeFieldNames, fieldRenameMessage } from "../../utils/fieldNames";

export type ImportSource = "sql" | "json";

interface DiagramImportParams {
  onReplace: (source: ImportSource, content: ReplaceContent) => Promise<void>;
}

const serverMessage = (error: unknown) =>
  (error as { response?: { data?: { message?: string } } })?.response?.data?.message;

export function useDiagramImport({ onReplace }: DiagramImportParams) {
  const [modal, modalContextHolder] = Modal.useModal();
  const [messageApi, messageContextHolder] = message.useMessage();
  const [importing, setImporting] = useState(false);

  const handleFileUpload = (event: Event) => {
    const target = event.target as HTMLInputElement;
    const file = target.files?.[0];
    if (!file) return;

    setImporting(true);

    const reader = new FileReader();

    const isSql = file.name.toLowerCase().endsWith(".sql");

    reader.onload = (readerEvent) => {
      const content = readerEvent.target?.result as string;

      if (isSql) {
        void importSql(content);
        return;
      }

      void importJson(content);
    };

    reader.onerror = () => {
      messageApi.error("Não foi possível ler o arquivo.");
      setImporting(false);
    };

    reader.readAsText(file);
  };

  const importJson = async (content: string) => {
    let replacement: ReplaceContent;
    let importWarnings: string[];
    try {
      const parsed = JSON.parse(content);
      const importedNodes = Array.isArray(parsed.nodes) ? parsed.nodes : null;
      const importedEdges = Array.isArray(parsed.edges) ? parsed.edges : null;

      if (!importedNodes || !importedEdges) {
        throw new Error("Arquivo inválido");
      }

      importWarnings = [];
      const named = dedupeNodeNames(importedNodes as CustomNode[]);
      importWarnings.push(...named.renamed.map(renameMessage));
      const fixedNodes = named.nodes.map((node: CustomNode) => {
        if (node?.type !== "entityNode" || !Array.isArray(node.data?.fields)) return node;
        const tableName = node.data?.name || "sem nome";
        const deduped = dedupeFieldNames(node.data.fields as Field[]);
        importWarnings.push(...deduped.renamed.map((change) => fieldRenameMessage(tableName, change)));
        const { fields, fix } = ensurePrimaryKey(deduped.fields);
        const message = pkFixMessage(tableName, fix);
        if (message) importWarnings.push(message);
        if (!message && !deduped.renamed.length) return node;
        return { ...node, data: { ...node.data, fields } };
      });

      replacement = {
        name: parsed.diagramName || parsed.name || undefined,
        nodes: fixedNodes,
        edges: importedEdges,
      };
    } catch {
      messageApi.error("Arquivo inválido. Selecione um JSON de diagrama válido.");
      setImporting(false);
      return;
    }

    try {
      await onReplace("json", replacement);
      messageApi.success("Diagrama importado com sucesso. O estado anterior ficou guardado no histórico.");
      if (importWarnings.length) showWarnings("Alguns itens foram ajustados na importação", importWarnings);
    } catch (error) {
      messageApi.error(serverMessage(error) || "Não foi possível importar o diagrama.");
    } finally {
      setImporting(false);
    }
  };

  const showWarnings = (title: string, warnings: string[]) =>
    modal.warning({
      title,
      width: 560,
      content: (
        <ul
          style={{
            paddingLeft: 18,
            margin: 0,
            maxHeight: 300,
            overflowY: "auto",
          }}
        >
          {warnings.map((warning, index) => (
            <li key={index}>{warning}</li>
          ))}
        </ul>
      ),
    });

  const importSql = async (content: string) => {
    let parsed: ReturnType<typeof parseSqlToDiagram>;
    try {
      parsed = parseSqlToDiagram(content);
    } catch (error) {
      messageApi.error(error instanceof SqlImportError ? error.message : "Não foi possível interpretar o arquivo SQL.");
      setImporting(false);
      return;
    }

    const { nodes, edges, warnings, tableCount, relationCount, viewCount, indexCount } = parsed;

    try {
      await onReplace("sql", { nodes, edges });

      const count = (value: number, singular: string, plural: string) => `${value} ${value === 1 ? singular : plural}`;
      const parts = [
        count(tableCount, "tabela", "tabelas"),
        count(relationCount, "relacionamento", "relacionamentos"),
        ...(indexCount ? [count(indexCount, "índice", "índices")] : []),
        ...(viewCount ? [count(viewCount, "view", "views")] : []),
      ];
      const summary = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} e ${parts[parts.length - 1]}` : parts[0];
      messageApi.success(`SQL importado: ${summary}`);

      if (warnings.length) showWarnings("Alguns trechos do SQL não foram convertidos", warnings);
    } catch (error) {
      messageApi.error(serverMessage(error) || "Não foi possível importar o arquivo SQL.");
    } finally {
      setImporting(false);
    }
  };

  const handleImportClick = () => {
    modal.confirm({
      title: "Importar diagrama",
      content:
        "Selecione um diagrama (.json) ou um script SQL com CREATE TABLE (.sql, MySQL ou PostgreSQL). O diagrama atual será substituído. Deseja continuar?",
      okText: "Continuar",
      cancelText: "Cancelar",
      onOk: () => {
        const fileInput = document.createElement("input");
        fileInput.type = "file";
        fileInput.accept = ".json,.sql";
        fileInput.onchange = handleFileUpload;
        fileInput.click();
      },
    });
  };

  return {
    importing,
    startImport: handleImportClick,
    contextHolder: (
      <>
        {modalContextHolder}
        {messageContextHolder}
      </>
    ),
  };
}
