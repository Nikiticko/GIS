variable "IMAGE_PREFIX" {
  default = "ghcr.io/local/gis"
}

variable "GITHUB_SHA" {
  default = "local"
}

target "api" {
  context    = "."
  dockerfile = "docker/api.Dockerfile"
  tags       = ["${IMAGE_PREFIX}/gis-api:${GITHUB_SHA}"]
  cache-from = ["type=gha,scope=gis-api"]
  cache-to   = ["type=gha,scope=gis-api,mode=max"]
}

target "web" {
  context    = "."
  dockerfile = "docker/web.Dockerfile"
  tags       = ["${IMAGE_PREFIX}/gis-web:${GITHUB_SHA}"]
  cache-from = ["type=gha,scope=gis-web"]
  cache-to   = ["type=gha,scope=gis-web,mode=max"]
}

group "default" {
  targets = ["api", "web"]
}
