# syntax=docker/dockerfile:1

FROM mcr.microsoft.com/dotnet/sdk:11.0 AS build
WORKDIR /src

COPY CsharpBlazorBoilerplate.csproj ./
RUN dotnet restore

COPY . .
RUN dotnet publish CsharpBlazorBoilerplate.csproj -c Release -o /app/publish

FROM mcr.microsoft.com/dotnet/aspnet:11.0 AS runtime
WORKDIR /app

COPY --from=build /app/publish .
COPY scripts/apply-migrations.sh /app/scripts/apply-migrations.sh

RUN apt-get update && apt-get install -y --no-install-recommends postgresql-client && rm -rf /var/lib/apt/lists/*

ENV ASPNETCORE_URLS=http://+:8080
EXPOSE 8080

USER app
ENTRYPOINT ["sh", "-c", "sh /app/scripts/apply-migrations.sh; exec dotnet CsharpBlazorBoilerplate.dll"]
