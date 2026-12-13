plugins {
    `java-library`
    id("net.neoforged.moddev") version "2.0.150"
}

version = "1.0.0"
group = "ru.sredizemye"
java.toolchain.languageVersion.set(JavaLanguageVersion.of(21))
neoForge.version = "21.1.268"

tasks.processResources {
    inputs.property("version", project.version)
    filesMatching("META-INF/neoforge.mods.toml") {
        expand("version" to project.version)
    }
}

tasks.jar {
    archiveFileName.set("sredizemye-window.jar")
    isPreserveFileTimestamps = false
    isReproducibleFileOrder = true
}

// Publish with the pack's existing hashed assets, including on a CI checkout without client-mods/.
tasks.register<Copy>("stageMod") {
    from(tasks.jar)
    into("../pack/managed/mods")
}
