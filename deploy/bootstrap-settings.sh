compose_literal() {
    local value=$1
    value=${value//\\/\\\\}
    value=${value//\"/\\\"}
    value=${value//\$/\$\$}
    printf '"%s"' "$value"
}

bootstrap_settings() {
    local domain=$1 admin_user=$2 admin_password default_port port settings listeners
    local -a limits
    local admin_user_max password_min password_max
    IFS= read -r admin_password || die 'Provide the website admin password on standard input.'
    [[ -n $admin_user && $admin_user != [[:space:]]* && $admin_user != *[[:space:]] &&
        $admin_user != *$'\r'* && $admin_user != *$'\n'* && $admin_password != *$'\r'* ]] \
        || die 'Use a single-line username and password without surrounding whitespace on the username.'
    mapfile -t limits < <(awk '
        $1 == "export" && $2 == "const" && $4 == "=" && $5 ~ /^[0-9]+$/ { limits[$3] = $5 }
        END { print limits["adminUserMaxLength"]; print limits["adminPasswordMinLength"]; print limits["adminPasswordMaxLength"] }
    ' shared/admin-contract.js)
    [[ ${#limits[@]} == 3 ]] || die 'Could not read the release admin credential limits.'
    admin_user_max=${limits[0]} password_min=${limits[1]} password_max=${limits[2]}
    [[ $admin_user_max =~ ^[0-9]+$ && $password_min =~ ^[0-9]+$ && $password_max =~ ^[0-9]+$ ]] \
        || die 'Could not read the release admin credential limits.'
    (( ${#admin_user} <= admin_user_max && ${#admin_password} >= password_min && ${#admin_password} <= password_max )) \
        || die "Use a username of up to $admin_user_max characters and a password of $password_min–$password_max characters."

    [[ ! -L .env ]] || die 'Replace the .env symlink with a private configuration file before bootstrapping.'
    if [[ ! -e .env ]]; then
        default_port=$(sed -n 's/^PORT=//p' .env.example)
        [[ $default_port =~ ^[1-9][0-9]{0,4}$ ]] || die 'Could not read a default production port.'
        for (( port=default_port; port<=65535; port++ )); do
            listeners=$(ss -H -ltn "sport = :$port") || die 'Could not check the local listening ports.'
            [[ -z $listeners ]] && break
        done
        (( port <= 65535 )) || die 'No free production port was found.'
        {
            printf 'TVOYAMOIKA_SITE_DOMAIN=%s\nPORT=%s\n' "$domain" "$port"
            printf 'ADMIN_USER=%s\n' "$(compose_literal "$admin_user")"
            printf 'ADMIN_PASSWORD=%s\n' "$(compose_literal "$admin_password")"
        } | create_env .env
    fi
    [[ -f .env ]] || die 'Expected a private .env file.'
    [[ $(production_site_domain) == "$domain" ]] \
        || die 'The existing .env uses different site settings. Keep it and use the existing deployment workflow.'
    settings=$(production '' config --environment 2>/dev/null) || die 'Could not read the private production settings.'
    [[ $(sed -n 's/^ADMIN_USER=//p' <<< "$settings") == "$admin_user" &&
        $(sed -n 's/^ADMIN_PASSWORD=//p' <<< "$settings") == "$admin_password" ]] \
        || die 'The supplied admin credentials differ from the existing .env.'
    chmod 600 -- .env
}
