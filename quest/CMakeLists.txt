# Two builds from one file: with the NDK's toolchain the mod, without it the core and its test. build.sh runs both.
cmake_minimum_required(VERSION 3.22)
project(onefifteen C CXX)
set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_EXPORT_COMPILE_COMMANDS ON)
find_package(Threads REQUIRED)
# the log and TLS name source files: without the folders of whoever built it
add_compile_options(-ffile-prefix-map=${CMAKE_SOURCE_DIR}/= -ffile-prefix-map=${MBEDTLS}/=mbedtls/)

# TLS, from source: Quest mods have nothing of the kind to share
set(ENABLE_TESTING OFF CACHE BOOL "" FORCE)
set(ENABLE_PROGRAMS OFF CACHE BOOL "" FORCE)
set(MBEDTLS_FATAL_WARNINGS OFF CACHE BOOL "" FORCE)
set(MBEDTLS_USER_CONFIG_FILE ${CMAKE_SOURCE_DIR}/core/mbedtls_config.h CACHE STRING "" FORCE)
set(CMAKE_POSITION_INDEPENDENT_CODE ON)
add_subdirectory(${MBEDTLS} mbedtls EXCLUDE_FROM_ALL)

# no game or mod headers in here, ever
file(GLOB core CONFIGURE_DEPENDS core/*.cpp)
add_library(core STATIC ${core})
target_compile_options(core PRIVATE -Wall -Wextra -Werror -Wno-missing-field-initializers)
target_include_directories(core SYSTEM PUBLIC ${CMAKE_SOURCE_DIR}/extern/includes/beatsaber-hook/shared/rapidjson/include)
target_link_libraries(core PUBLIC mbedtls mbedx509 mbedcrypto z Threads::Threads)

# what the screens show and where, just as far from the game
file(GLOB look CONFIGURE_DEPENDS look/*.cpp)
add_library(look STATIC ${look})
target_compile_options(look PRIVATE -Wall -Wextra -Werror -Wno-missing-field-initializers)
target_link_libraries(look PUBLIC core)

add_executable(core-sim EXCLUDE_FROM_ALL sim/main.cpp)
target_link_libraries(core-sim core)
if(NOT ANDROID)
    add_executable(core-test test/main.cpp)
    target_link_libraries(core-test core)
    add_executable(screens test/Paper.cpp)
    target_link_libraries(screens look)
    return()
endif()

set(inc ${CMAKE_SOURCE_DIR}/extern/includes)
file(GLOB game CONFIGURE_DEPENDS game/*.cpp)
# the hook library's own way to write over a function comes as source, for every mod to build in
# "build.sh emu" only: something to press the buttons with where there is no headset, and a server of our own
set(EMU_SERVER "" CACHE STRING "")
if(EMU_SERVER)
    list(APPEND game emu/Emu.cpp)
endif()
add_library(onefifteen SHARED ${game} ${inc}/beatsaber-hook/shared/inline-hook/And64InlineHook.cpp)
# the drawings are the PC mod's
get_filename_component(art ${CMAKE_SOURCE_DIR}/../pc/Game/art ABSOLUTE)
file(GLOB drawings ${art}/*.png)
set_source_files_properties(game/Parts.cpp PROPERTIES OBJECT_DEPENDS "${drawings}")
target_compile_definitions(onefifteen PRIVATE MOD_ID="onefifteen" MOD_VERSION="${MOD_VERSION}" ART_DIR="${art}" UNITY_2021 HAS_CODEGEN NEED_UNSAFE_CSHARP FMT_HEADER_ONLY)
if(EMU_SERVER)
    target_compile_definitions(onefifteen PRIVATE EMU_SERVER="${EMU_SERVER}")
endif()
target_compile_options(onefifteen PRIVATE -Wall -Wno-unused-variable -Wno-invalid-offsetof -Wno-extra-qualification -fdeclspec -frtti -fexceptions -fvisibility=hidden)
target_include_directories(onefifteen SYSTEM PRIVATE
    ${inc} ${inc}/bs-cordl/include ${inc}/fmt/fmt/include ${inc}/paper2_scotland2/shared/utfcpp/source
    ${inc}/libil2cpp/il2cpp/libil2cpp ${inc}/libil2cpp/il2cpp/external/baselib/Include
    ${inc}/libil2cpp/il2cpp/external/baselib/Platforms/Android/Include)
target_link_directories(onefifteen PRIVATE ${CMAKE_SOURCE_DIR}/extern/libs)
target_link_libraries(onefifteen PRIVATE look core sl2 beatsaber-hook paper2_scotland2 custom-types bsml songcore log)
target_link_options(onefifteen PRIVATE -Wl,--no-undefined -Wl,--gc-sections -Wl,--exclude-libs,ALL)
