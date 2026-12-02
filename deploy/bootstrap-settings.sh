compose_literal() {
    local value=$1
    value=${value//\\/\\\\}
    value=${value//\"/\\\"}
    value=${value//\$/\$\$}
    printf '"%s"' "$value"
}

validate_bootstrap_credentials() {
    local image=$1 admin_user=$2 admin_password=$3
    printf '%s\0%s\0' "$admin_user" "$admin_password" |
        docker run --rm --pull never -i --network none --entrypoint node "$image" \
            --disable-warning=ExperimentalWarning --input-type=module -e '
                import { readFileSync } from "node:fs"
                import { makeApp } from "./server/app.js"
                const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
                const [user, password] = decoder.decode(readFileSync(0)).split("\0")
                if (user.trim() !== user || !password) {
                    throw new Error("Provide an admin username without surrounding whitespace and a nonempty password.")
                }
                makeApp({ dbPath: ":memory:", user, password })
            '
}

bootstrap_settings() (
    set +a +x
    local domain=$1 admin_user=$2 image=$3 admin_password default_port port settings listeners env_file=.env
    export -n admin_password settings
    IFS= read -r admin_password || die 'Provide the website admin password on standard input.'

    [[ ! -L .env ]] || die 'Replace the .env symlink with a private configuration file before bootstrapping.'
    if [[ ! -e .env ]]; then
        validate_bootstrap_credentials "$image" "$admin_user" "$admin_password" \
            || die 'The release could not validate the supplied admin credentials.'
        default_port=$(sed -n 's/^PORT=//p' .env.example)
        [[ $default_port =~ ^[1-9][0-9]{0,4}$ ]] || die 'Could not read a default production port.'
        for (( port=default_port; port<=65535; port++ )); do
            listeners=$(ss -H -ltn "sport = :$port") || die 'Could not check the local listening ports.'
            [[ -z $listeners ]] && break
        done
        (( port <= 65535 )) || die 'No free production port was found.'
        env_file=$(mktemp .env.bootstrap.XXXXXXXX)
        trap 'rm -f -- "$env_file"' EXIT
        {
            printf 'TVOYAMOIKA_SITE_DOMAIN=%s\nPORT=%s\n' "$domain" "$port"
            printf 'ADMIN_USER=%s\n' "$(compose_literal "$admin_user")"
            printf 'ADMIN_PASSWORD=%s\n' "$(compose_literal "$admin_password")"
        } > "$env_file"
    fi
    [[ -f $env_file ]] || die 'Expected a private .env file.'
    [[ $(production_site_domain "$env_file") == "$domain" ]] \
        || die 'The existing .env uses different site settings. Keep it and use the existing deployment workflow.'
    settings=$(compose_for "$production_project" "$env_file" compose.production.yaml '' config --environment 2>/dev/null) \
        || die 'Could not read the private production settings.'
    [[ $(sed -n 's/^ADMIN_USER=//p' <<< "$settings") == "$admin_user" &&
        $(sed -n 's/^ADMIN_PASSWORD=//p' <<< "$settings") == "$admin_password" ]] \
        || die 'The admin credentials do not match the resolved production settings.'
    if [[ $env_file != .env ]]; then
        create_env .env < "$env_file"
    else
        chmod 600 -- .env
    fi
)
