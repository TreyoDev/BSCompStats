# Two builds from one file: with the NDK's toolchain the mod, without it the core and its test. build.sh runs both.
cmake_minimum_required(VERSION 3.22)
project(onefifteen CXX)
set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_EXPORT_COMPILE_COMMANDS ON)
find_package(Threads REQUIRED)

# no game or mod headers in here, ever
file(GLOB core CONFIGURE_DEPENDS core/*.cpp)
add_library(core STATIC ${core})
target_compile_options(core PRIVATE -Wall -Wextra -Werror)
set_target_properties(core PROPERTIES POSITION_INDEPENDENT_CODE ON)

if(NOT ANDROID)
    add_executable(core-test test/main.cpp)
    target_link_libraries(core-test core Threads::Threads)
    return()
endif()

set(inc ${CMAKE_SOURCE_DIR}/extern/includes)
file(GLOB game CONFIGURE_DEPENDS game/*.cpp)
add_library(onefifteen SHARED ${game})
target_compile_definitions(onefifteen PRIVATE MOD_ID="onefifteen" MOD_VERSION="${MOD_VERSION}" UNITY_2021 HAS_CODEGEN NEED_UNSAFE_CSHARP FMT_HEADER_ONLY)
target_compile_options(onefifteen PRIVATE -Wall -Wno-unused-variable -Wno-invalid-offsetof -Wno-extra-qualification -fdeclspec -frtti -fexceptions -fvisibility=hidden)
target_include_directories(onefifteen SYSTEM PRIVATE
    ${inc} ${inc}/bs-cordl/include ${inc}/fmt/fmt/include ${inc}/paper2_scotland2/shared/utfcpp/source
    ${inc}/libil2cpp/il2cpp/libil2cpp ${inc}/libil2cpp/il2cpp/external/baselib/Include
    ${inc}/libil2cpp/il2cpp/external/baselib/Platforms/Android/Include)
target_link_directories(onefifteen PRIVATE ${CMAKE_SOURCE_DIR}/extern/libs)
target_link_libraries(onefifteen PRIVATE core sl2 beatsaber-hook paper2_scotland2 custom-types bsml songcore log)
target_link_options(onefifteen PRIVATE -Wl,--no-undefined -Wl,--gc-sections)
