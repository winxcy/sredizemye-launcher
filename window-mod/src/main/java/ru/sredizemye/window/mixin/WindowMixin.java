package ru.sredizemye.window.mixin;

import com.llamalad7.mixinextras.injector.wrapoperation.Operation;
import com.llamalad7.mixinextras.injector.wrapoperation.WrapOperation;
import com.mojang.blaze3d.platform.Window;
import net.neoforged.fml.loading.FMLConfig;
import org.lwjgl.glfw.GLFW;
import org.lwjgl.system.Platform;
import org.slf4j.LoggerFactory;
import org.spongepowered.asm.mixin.Final;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Shadow;
import org.spongepowered.asm.mixin.Unique;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

import java.util.function.IntSupplier;
import java.util.function.LongSupplier;
import java.util.function.Supplier;

@Mixin(Window.class)
abstract class WindowMixin {
    @Shadow @Final private long window;
    @Shadow private boolean fullscreen;
    @Unique private boolean sredizemye$showOnFirstFrame;
    @Unique private boolean sredizemye$awaitingFrame;

    @WrapOperation(method = "<init>", at = @At(value = "INVOKE",
            target = "Lnet/neoforged/fml/loading/ImmediateWindowHandler;setupMinecraftWindow(Ljava/util/function/IntSupplier;Ljava/util/function/IntSupplier;Ljava/util/function/Supplier;Ljava/util/function/LongSupplier;)J"))
    private long sredizemye$createWindow(IntSupplier width, IntSupplier height, Supplier<String> title,
                                         LongSupplier monitor, Operation<Long> create) {
        // Only the no-splash provider creates a new window here. GLFW ignores VISIBLE in exclusive fullscreen.
        boolean windows = Platform.get() == Platform.WINDOWS;
        boolean defer = Boolean.parseBoolean(System.getProperty("sredizemye.deferWindow", Boolean.toString(windows)));
        // The Windows launcher also waits for this signal when a driver needs the opt-out.
        sredizemye$awaitingFrame = windows || defer;
        if (!defer || fullscreen || FMLConfig.getBoolConfigValue(FMLConfig.ConfigValue.EARLY_WINDOW_CONTROL)) {
            return create.call(width, height, title, monitor);
        }

        GLFW.glfwWindowHint(GLFW.GLFW_VISIBLE, GLFW.GLFW_FALSE);
        try {
            long handle = create.call(width, height, title, monitor);
            sredizemye$showOnFirstFrame = handle != 0L;
            return handle;
        } finally {
            // Hints also affect any auxiliary windows created later by other mods.
            GLFW.glfwWindowHint(GLFW.GLFW_VISIBLE, GLFW.GLFW_TRUE);
        }
    }

    @Inject(method = "updateDisplay", at = @At(value = "INVOKE",
            target = "Lcom/mojang/blaze3d/systems/RenderSystem;flipFrame(J)V", shift = At.Shift.AFTER))
    private void sredizemye$afterSwap(CallbackInfo ci) {
        if (!sredizemye$awaitingFrame) return;
        sredizemye$awaitingFrame = false;
        if (sredizemye$showOnFirstFrame) GLFW.glfwShowWindow(window);
        LoggerFactory.getLogger("sredizemye_window").info("SREDIZEMYE_WINDOW_SHOWN");
    }
}
