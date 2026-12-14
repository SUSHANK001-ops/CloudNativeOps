
#!/bin/sh
set -eu

# Read the DNS server provided by the container runtime.
DNS_RESOLVER="$(
  awk '$1 == "nameserver" { print $2; exit }' /etc/resolv.conf
)"

if [ -z "$DNS_RESOLVER" ]; then
  echo "ERROR: No DNS resolver found in /etc/resolv.conf" >&2
  exit 1
fi

echo "Starting TaskFlow Nginx with DNS resolver: $DNS_RESOLVER"

# Replace the DNS placeholder in the Nginx configuration.
sed "s|\${NGINX_DNS_RESOLVER}|${DNS_RESOLVER}|g" \
  /etc/nginx/nginx.conf.template \
  > /tmp/taskflow-nginx.conf

# Validate the generated configuration.
nginx -t -c /tmp/taskflow-nginx.conf

# Start Nginx in the foreground.
exec nginx -c /tmp/taskflow-nginx.conf -g 'daemon off;'
