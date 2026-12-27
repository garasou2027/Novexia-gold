cmake_minimum_required(VERSION 3.22.1)
project("novexia_miner")

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

add_library(
  novexia_miner
  SHARED
  sha256d.cpp
  native_jni.cpp
)

target_compile_options(novexia_miner PRIVATE -O3 -Wall -Wextra)

find_library(log-lib log)
target_link_libraries(novexia_miner ${log-lib})
