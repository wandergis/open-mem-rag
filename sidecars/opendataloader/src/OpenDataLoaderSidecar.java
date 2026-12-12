import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import org.opendataloader.pdf.api.Config;
import org.opendataloader.pdf.api.OpenDataLoaderPDF;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.Executors;
import java.util.logging.Level;
import java.util.logging.Logger;

/**
 * Minimal persistent HTTP wrapper around the OpenDataLoader Java API.
 *
 * One JVM handles requests sequentially. Run multiple containers for parallel
 * document throughput; OpenDataLoader's per-document processing is not
 * documented as thread-safe.
 */
public final class OpenDataLoaderSidecar {
  private static final ObjectMapper JSON = new ObjectMapper();
  private static final Logger LOG = Logger.getLogger("OpenDataLoaderSidecar");
  private static final String HOST = env("HOST", "0.0.0.0");
  private static final int PORT = Integer.parseInt(env("PORT", "8084"));
  private static final long MAX_PDF_BYTES = Long.parseLong(env("MAX_PDF_BYTES", "104857600"));
  private static final int THREADS = Integer.parseInt(env("ODL_THREADS", "1"));
  private static final String TOKEN = env("ODL_SIDECAR_TOKEN", "");

  public static void main(String[] args) throws IOException {
    Logger.getLogger("org.opendataloader").setLevel(Level.WARNING);

    HttpServer server = HttpServer.create(new InetSocketAddress(HOST, PORT), 0);
    server.createContext("/health", OpenDataLoaderSidecar::health);
    server.createContext("/parse", OpenDataLoaderSidecar::parse);
    server.setExecutor(Executors.newSingleThreadExecutor());
    Runtime.getRuntime().addShutdownHook(new Thread(OpenDataLoaderPDF::shutdown));
    server.start();
    LOG.info("OpenDataLoader sidecar listening on " + HOST + ":" + PORT);
  }

  private static void health(HttpExchange exchange) throws IOException {
    respond(exchange, 200, Map.of("ok", true, "service", "opendataloader-sidecar"));
  }

  private static void parse(HttpExchange exchange) throws IOException {
    if (!"POST".equalsIgnoreCase(exchange.getRequestMethod())) {
      respond(exchange, 405, Map.of("error", "use POST /parse"));
      return;
    }
    if (!authorized(exchange)) {
      respond(exchange, 401, Map.of("error", "unauthorized"));
      return;
    }

    byte[] body;
    try {
      body = readLimited(exchange.getRequestBody(), MAX_PDF_BYTES);
    } catch (IOException error) {
      respond(exchange, 413, Map.of("error", error.getMessage()));
      return;
    }
    if (body.length == 0) {
      respond(exchange, 400, Map.of("error", "empty request body"));
      return;
    }

    Path work = Files.createTempDirectory("odl-sidecar-");
    Path pdf = work.resolve("input.pdf");
    Path output = work.resolve("out");
    Files.createDirectories(output);
    long started = System.nanoTime();

    try {
      Files.write(pdf, body);
      Config config = new Config();
      config.setGenerateMarkdown(true);
      config.setGenerateJSON(true);
      config.setGenerateText(false);
      config.setGenerateHtml(false);
      config.setImageOutput(Config.IMAGE_OUTPUT_OFF);
      config.setKeepLineBreaks(true);
      config.setMarkdownPageSeparator("\n<!-- page:%page-number% -->\n");
      config.setOutputFolder(output.toString());
      config.setOutputStdout(false);
      if (THREADS > 0) config.setThreads(THREADS);

      String tableMethod = header(exchange, "X-ODL-Table-Method");
      if (tableMethod != null && Config.isValidTableMethod(tableMethod)) {
        config.setTableMethod(tableMethod);
      }
      if ("true".equalsIgnoreCase(header(exchange, "X-ODL-Use-Struct-Tree"))) {
        config.setUseStructTree(true);
      }

      OpenDataLoaderPDF.processFile(pdf.toString(), config);
      Path markdownPath = findMarkdown(output);
      String markdown = markdownPath == null
        ? ""
        : Files.readString(markdownPath, StandardCharsets.UTF_8);

      Map<String, Object> result = new LinkedHashMap<>();
      result.put("markdown", markdown);
      result.put("pageCount", countPages(markdown));
      result.put("pageSignals", readPageSignals(findJson(output)));
      result.put("elapsedMs", (System.nanoTime() - started) / 1_000_000);
      result.put("warnings", List.of());
      respond(exchange, 200, result);
    } catch (Exception error) {
      LOG.log(Level.WARNING, "parse failed", error);
      String message = error.getMessage() == null ? error.toString() : error.getMessage();
      respond(exchange, 500, Map.of("error", message));
    } finally {
      deleteRecursively(work);
    }
  }

  private static boolean authorized(HttpExchange exchange) {
    if (TOKEN.isBlank()) return true;
    String header = exchange.getRequestHeaders().getFirst("Authorization");
    if (header == null) return false;
    byte[] expected = ("Bearer " + TOKEN).getBytes(StandardCharsets.UTF_8);
    byte[] actual = header.getBytes(StandardCharsets.UTF_8);
    return MessageDigest.isEqual(expected, actual);
  }

  private static String header(HttpExchange exchange, String name) {
    String value = exchange.getRequestHeaders().getFirst(name);
    return value == null ? null : value.trim();
  }

  private static Path findMarkdown(Path directory) throws IOException {
    try (var stream = Files.list(directory)) {
      return stream
        .filter((path) -> path.getFileName().toString().toLowerCase().endsWith(".md"))
        .findFirst()
        .orElse(null);
    }
  }

  private static Path findJson(Path directory) throws IOException {
    try (var stream = Files.list(directory)) {
      return stream
        .filter((path) -> path.getFileName().toString().toLowerCase().endsWith(".json"))
        .findFirst()
        .orElse(null);
    }
  }

  private static List<Map<String, Object>> readPageSignals(Path jsonPath) {
    if (jsonPath == null) return List.of();
    try {
      JsonNode root = JSON.readTree(jsonPath.toFile());
      Map<Integer, Map<String, Object>> byPage = new LinkedHashMap<>();
      for (JsonNode kid : root.path("kids")) {
        int pageNo = kid.path("page number").asInt(-1);
        String type = kid.path("type").asText("");
        if (pageNo < 1 || (!"table".equals(type) && !"formula".equals(type))) {
          continue;
        }
        Map<String, Object> signal = byPage.computeIfAbsent(pageNo, (page) -> {
          Map<String, Object> item = new LinkedHashMap<>();
          item.put("pageNo", page);
          return item;
        });
        if ("table".equals(type)) signal.put("hasTable", true);
        if ("formula".equals(type)) signal.put("hasFormula", true);
      }
      return new ArrayList<>(byPage.values());
    } catch (IOException error) {
      LOG.log(Level.WARNING, "could not read OpenDataLoader JSON signals", error);
      return List.of();
    }
  }

  private static int countPages(String markdown) {
    int count = 0;
    int index = 0;
    while ((index = markdown.indexOf("<!-- page:", index)) >= 0) {
      count += 1;
      index += 9;
    }
    return count;
  }

  private static byte[] readLimited(InputStream input, long limit) throws IOException {
    ByteArrayOutputStream output = new ByteArrayOutputStream();
    byte[] buffer = new byte[8192];
    long total = 0;
    int read;
    while ((read = input.read(buffer)) != -1) {
      total += read;
      if (total > limit) {
        throw new IOException("request body exceeds " + limit + " bytes");
      }
      output.write(buffer, 0, read);
    }
    return output.toByteArray();
  }

  private static void respond(HttpExchange exchange, int status, Object body) throws IOException {
    byte[] bytes = JSON.writeValueAsBytes(body);
    exchange.getResponseHeaders().set("Content-Type", "application/json; charset=utf-8");
    exchange.sendResponseHeaders(status, bytes.length);
    try (OutputStream output = exchange.getResponseBody()) {
      output.write(bytes);
    }
  }

  private static void deleteRecursively(Path root) {
    try (var stream = Files.walk(root)) {
      stream
        .sorted(Comparator.reverseOrder())
        .forEach((path) -> {
          try {
            Files.deleteIfExists(path);
          } catch (IOException ignored) {
            // Best-effort temp cleanup.
          }
        });
    } catch (IOException ignored) {
      // Best-effort temp cleanup.
    }
  }

  private static String env(String name, String fallback) {
    String value = System.getenv(name);
    return value == null || value.isBlank() ? fallback : value;
  }
}