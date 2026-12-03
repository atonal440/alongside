package com.atonal440.alongside.domain

import kotlinx.datetime.DateTimeUnit
import kotlinx.datetime.LocalDate
import kotlinx.datetime.number
import kotlinx.datetime.plus

// The parser's calendar arithmetic was written against java.time. These shims keep that code unchanged on
// kotlinx-datetime, which is the one date library that compiles for both the JVM and JavaScript targets.

internal fun LocalDate.plusDays(n: Long): LocalDate = plus(n, DateTimeUnit.DAY)
internal fun LocalDate.minusDays(n: Long): LocalDate = plus(-n, DateTimeUnit.DAY)
internal fun LocalDate.plusMonths(n: Long): LocalDate = plus(n, DateTimeUnit.MONTH)
internal fun LocalDate.isBefore(other: LocalDate): Boolean = this < other
internal fun LocalDate.isAfter(other: LocalDate): Boolean = this > other
internal fun LocalDate.toEpochDay(): Long = toEpochDays().toLong()
internal val LocalDate.monthValue: Int get() = month.number
