ARG ODL_VERSION=2.6.0

FROM node:22-bookworm-slim AS jar
ARG ODL_VERSION
WORKDIR /app
RUN npm init -y >/dev/null 2>&1 \
  && npm install --no-audit --no-fund @opendataloader/pdf@${ODL_VERSION}

FROM eclipse-temurin:21-jdk AS build
WORKDIR /app
COPY --from=jar /app/node_modules/@opendataloader/pdf/lib/opendataloader-pdf-cli.jar ./opendataloader.jar
COPY src ./src
RUN javac -cp opendataloader.jar -d classes src/OpenDataLoaderSidecar.java

FROM eclipse-temurin:21-jre
WORKDIR /app
COPY --from=build /app/opendataloader.jar ./opendataloader.jar
COPY --from=build /app/classes ./classes

ENV PORT=8084 \
    MAX_PDF_BYTES=104857600 \
    ODL_THREADS=1

EXPOSE 8084

CMD ["java", "-Xms128m", "-Xmx1g", "-cp", "opendataloader.jar:classes", "OpenDataLoaderSidecar"]